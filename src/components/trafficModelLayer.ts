import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  buildTileRoads,
  joinTiles,
  lonOf,
  latOf,
  ROAD_CLASSES,
  tileKey,
  type RoadFeature,
  type Road,
  type TileId,
} from "@/lib/trafficNetwork";
import { carPose, CAR_LENGTH_M, MAX_CARS, Traffic, type Pose } from "@/lib/trafficSim";

export const TRAFFIC_LAYER = "traffic-3d";
// Below this zoom cars would be a few pixels long, so none are simulated or drawn.
export const TRAFFIC_MIN_ZOOM = 16;

const SOURCE = "openmaptiles";
const SOURCE_LAYER = "transportation";
const M_PER_PX_Z0 = 78271.517;
const CHECK_MS = 250; // how often to look at which tiles the view needs
const MAINTAIN_MS = 600; // how often to drop far cars and top up the rest
const QUERY_MS = 300; // at most this often, read newly loaded road tiles
const KEEP_TILES = 40; // road tiles kept in memory once built
const TARGET_FPS = 60; // the cars' frame rate cap, on displays faster than this
const HEIGHT_EVERY = 20; // frames between ground-height lookups for each car
const CAR_WIDTH_M = 1.8;

const PALETTE = ["#f2f2f0", "#1c1d20", "#9ea3a8", "#5b6068", "#2f5d9e", "#a82a2a", "#3f7a4f", "#c9a23a"].map(
  (hex) => new THREE.Color(hex),
);

const ROAD_FILTER: maplibregl.FilterSpecification = ["match", ["get", "class"], ROAD_CLASSES, true, false];

// A car built from boxes, 4.3 m long, nose towards +Z, wheels on y=0. Vertex colours give body, glass and
// tyres; the per-car tint multiplies them.
function carGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: string, x: number, y: number, z: number) => {
    g.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colours, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    parts.push(g);
  };
  add(new THREE.BoxGeometry(CAR_WIDTH_M, 0.62, CAR_LENGTH_M), "#ffffff", 0, 0.53, 0);
  add(new THREE.BoxGeometry(1.6, 0.5, 2.3), "#ffffff", 0, 1.09, -0.2);
  add(new THREE.BoxGeometry(1.64, 0.26, 2.0), "#27303a", 0, 1.12, -0.2);
  for (const x of [-0.85, 0.85])
    for (const z of [-1.35, 1.35]) add(new THREE.CylinderGeometry(0.32, 0.32, 0.22, 10).rotateZ(Math.PI / 2), "#111111", x, 0.32, z);
  return mergeGeometries(parts);
}

// The few MapLibre internals used to read one tile's roads instead of every loaded tile's. All optional:
// if a MapLibre update moves them, the public querySourceFeatures is used instead.
type TileLike = {
  tileID?: { canonical?: TileId };
  querySourceFeatures?: (out: maplibregl.GeoJSONFeature[], params: object) => void;
};
type Internals = {
  style?: {
    tileManagers?: Record<string, { getRenderableIds?: () => string[]; getTileByID?: (id: string) => TileLike | undefined }>;
    _globalState?: object;
    projection?: { worldCoordinateHelper?: object };
  };
};
type VtFeature = { extent?: number; loadGeometry?: () => { x: number; y: number }[][] };

// The road lines of one feature, in Mercator: straight from the tile's own integer coordinates when MapLibre
// exposes them (exact, and no lon/lat round trip), else from the GeoJSON geometry.
function featureLines(f: maplibregl.GeoJSONFeature, tile: TileId): { xy?: [number, number][]; coords: [number, number][] }[] {
  const vt = (f as unknown as { _vectorTileFeature?: VtFeature })._vectorTileFeature;
  if (vt?.loadGeometry) {
    const extent = vt.extent ?? 4096;
    const n = 2 ** tile.z;
    return vt.loadGeometry().map((ring) => ({
      xy: ring.map((p): [number, number] => [(tile.x + p.x / extent) / n, (tile.y + p.y / extent) / n]),
      coords: [],
    }));
  }
  const g = f.geometry;
  const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
  return lines.map((coords) => ({ coords: coords as [number, number][] }));
}

function toRoadFeatures(features: maplibregl.GeoJSONFeature[], tile: TileId): RoadFeature[] {
  const out: RoadFeature[] = [];
  for (const f of features) {
    const p = f.properties;
    for (const line of featureLines(f, tile))
      out.push({
        cls: p.class,
        subclass: p.subclass,
        access: p.access,
        brunnel: p.brunnel,
        oneway: Number(p.oneway) || 0,
        ramp: Number(p.ramp) || 0,
        coords: line.coords,
        xy: line.xy,
        tile,
      });
  }
  return out;
}

export type TrafficLayer = maplibregl.CustomLayerInterface & { carCount: () => number };

export function createTrafficLayer(): TrafficLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const traffic = new Traffic();
  let mesh: THREE.InstancedMesh;
  let removed = false;
  let maxZoom = 14;

  // Road tiles: built once, kept (the data in a tile never changes).
  const tileRoads = new Map<string, { roads: Road[]; used: number }>();
  const unread = new Map<string, RoadFeature[]>(); // read from the map, not yet built
  let wanted: TileId[] = [];
  let netKey = "";
  let tilesArrived = true;
  let lastQuery = -Infinity;
  let lastCheck = -Infinity;
  let lastMaintain = -Infinity;
  let region = { x: 0, y: 0, radiusM: 0 };
  let haveView = false;

  // Frame timing.
  let lastFrame = 0;
  let frameMs = 1000 / 60; // the display's frame interval, as measured
  let raf = 0;
  let frame = 0;
  let shown = 0;

  scene.add(new THREE.AmbientLight(0xffffff, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-1, -1.5, 2);
  scene.add(sun);

  const mainMatrix = new THREE.Matrix4();
  const shift = new THREE.Matrix4();
  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const clip = new THREE.Vector4();
  const pose: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };
  let origin = { x: 0, y: 0 };

  // Off screen (or behind the camera), going by the last frame drawn.
  function offScreen(x: number, y: number) {
    if (!haveView) return true;
    clip.set(x - origin.x, y - origin.y, 0, 1).applyMatrix4(camera.projectionMatrix);
    if (clip.w <= 0) return true;
    return Math.abs(clip.x / clip.w) > 1.1 || Math.abs(clip.y / clip.w) > 1.1;
  }

  // The view's centre and how far around it to run cars: far enough to cover the screen, however far back
  // the map is tilted.
  function viewRegion() {
    const centre = map.getCenter();
    const c = maplibregl.MercatorCoordinate.fromLngLat(centre);
    const canvas = map.getCanvas();
    const mPerPx = (M_PER_PX_Z0 / 2 ** map.getZoom()) * Math.cos((centre.lat * Math.PI) / 180);
    const radiusM = Math.min(1200, Math.max(150, Math.hypot(canvas.clientWidth, canvas.clientHeight) * mPerPx * 0.6));
    return { x: c.x, y: c.y, radiusM, perM: c.meterInMercatorCoordinateUnits() };
  }

  // The road tiles (at the source's most detailed zoom) that the region touches.
  function tilesFor(r: { x: number; y: number; radiusM: number; perM: number }): TileId[] {
    const n = 2 ** maxZoom;
    const d = r.radiusM * 1.3 * r.perM;
    const out: TileId[] = [];
    for (let x = Math.floor((r.x - d) * n); x <= Math.floor((r.x + d) * n); x++)
      for (let y = Math.floor((r.y - d) * n); y <= Math.floor((r.y + d) * n); y++) out.push({ z: maxZoom, x, y });
    return out;
  }

  // Reads loaded map tiles that are wanted but not yet built. One tile at a time where MapLibre allows it.
  function readTiles(missing: Set<string>) {
    const internals = (map as unknown as Internals).style;
    const manager = internals?.tileManagers?.[SOURCE];
    const params = {
      sourceLayer: SOURCE_LAYER,
      filter: ROAD_FILTER,
      globalState: internals?._globalState,
      worldCoordinateHelper: internals?.projection?.worldCoordinateHelper,
    };
    if (manager?.getRenderableIds && manager.getTileByID && params.worldCoordinateHelper) {
      for (const id of manager.getRenderableIds()) {
        const tile = manager.getTileByID(id);
        const t = tile?.tileID?.canonical;
        if (!tile?.querySourceFeatures || !t) continue;
        const key = tileKey(t);
        if (!missing.has(key) || unread.has(key)) continue;
        const found: maplibregl.GeoJSONFeature[] = [];
        tile.querySourceFeatures(found, params);
        unread.set(key, toRoadFeatures(found, { z: t.z, x: t.x, y: t.y }));
        missing.delete(key);
      }
      return;
    }
    // Public route: every loaded tile at once. Only the wanted ones are decoded.
    const byTile = new Map<string, { tile: TileId; list: maplibregl.GeoJSONFeature[] }>();
    for (const f of map.querySourceFeatures(SOURCE, { sourceLayer: SOURCE_LAYER, filter: ROAD_FILTER })) {
      const t = { z: f._z, x: f._x, y: f._y } as TileId;
      const key = tileKey(t);
      if (!missing.has(key) || unread.has(key)) continue;
      const entry = byTile.get(key);
      if (entry) entry.list.push(f);
      else byTile.set(key, { tile: t, list: [f] });
    }
    for (const [key, { tile, list }] of byTile) unread.set(key, toRoadFeatures(list, tile));
  }

  // Keeps the network in step with the view: reads and builds new tiles (at most one build a frame, so a
  // busy tile never stalls a frame for long) and swaps the network only when its set of tiles changed.
  // Returns true while there is still work that needs another frame.
  function updateNetwork(now: number): boolean {
    if (now - lastCheck < CHECK_MS && !unread.size) return false;
    lastCheck = now;
    // OpenFreeMap's road tiles stop at zoom 14: at street level, every tile near the view is one of those.
    const src = map.getSource(SOURCE) as unknown as { maxzoom?: number } | undefined;
    if (src?.maxzoom) maxZoom = src.maxzoom;
    const r = viewRegion();
    region = { x: r.x, y: r.y, radiusM: r.radiusM };
    wanted = tilesFor(r);

    const missing = new Set<string>();
    for (const t of wanted) if (!tileRoads.has(tileKey(t))) missing.add(tileKey(t));
    let waiting = false;
    if (missing.size && tilesArrived) {
      if (now - lastQuery > QUERY_MS) {
        lastQuery = now;
        tilesArrived = false;
        readTiles(missing);
      } else waiting = true; // read them shortly
    }
    for (const [key, features] of unread) {
      unread.delete(key);
      if (tileRoads.has(key)) continue;
      tileRoads.set(key, { roads: buildTileRoads(features[0]?.tile ?? parseKey(key), features), used: now });
      break;
    }

    const have = wanted.map(tileKey).filter((k) => tileRoads.has(k));
    for (const k of have) tileRoads.get(k)!.used = now;
    const key = have.join(",");
    if (key !== netKey) {
      netKey = key;
      traffic.setNetwork(joinTiles(have.map((k) => tileRoads.get(k)!.roads)));
      lastMaintain = -Infinity;
      forgetOldTiles(new Set(have));
    }
    if (now - lastMaintain > MAINTAIN_MS) {
      lastMaintain = now;
      traffic.maintain(region, offScreen);
    }
    return waiting || unread.size > 0;
  }

  function forgetOldTiles(keep: Set<string>) {
    if (tileRoads.size <= KEEP_TILES) return;
    const old = [...tileRoads.entries()].filter(([k]) => !keep.has(k)).sort((a, b) => a[1].used - b[1].used);
    for (const [k] of old.slice(0, tileRoads.size - KEEP_TILES)) tileRoads.delete(k);
  }

  function onSourceData(e: maplibregl.MapSourceDataEvent) {
    if (e.sourceId === SOURCE) tilesArrived = true;
  }

  // Asks for the next frame. At 60 Hz or slower, every display frame. On faster displays, only once
  // 1/TARGET_FPS has passed, so a 120 Hz screen does not redraw the whole map twice as often.
  function askForFrame() {
    if (removed || raf) return;
    const target = 1000 / TARGET_FPS;
    if (frameMs >= target - 2) {
      map.triggerRepaint();
      return;
    }
    const tick = (t: number) => {
      raf = 0;
      if (removed) return;
      // MapLibre draws on the display frame after this one.
      if (t + frameMs - lastFrame >= target - frameMs / 2) map.triggerRepaint();
      else raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  return {
    id: TRAFFIC_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      mesh = new THREE.InstancedMesh(
        carGeometry(),
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2 }),
        MAX_CARS,
      );
      mesh.frustumCulled = false;
      mesh.setColorAt(0, PALETTE[0]); // allocates the colour buffer before the first draw
      mesh.count = 0;
      scene.add(mesh);
      m.on("sourcedata", onSourceData);
    },

    onRemove(m) {
      removed = true;
      if (raf) cancelAnimationFrame(raf);
      m.off("sourcedata", onSourceData);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      renderer.dispose();
    },

    render(_gl, args) {
      if (map.getZoom() < TRAFFIC_MIN_ZOOM) {
        lastFrame = 0;
        shown = 0;
        haveView = false;
        return;
      }
      // The display frame's own timestamp, so motion is even however long the map took to draw.
      const now = (document.timeline?.currentTime as number | null) ?? performance.now();
      const gap = lastFrame ? now - lastFrame : 0;
      if (gap > 4) frameMs = Math.min(frameMs * 1.002, gap); // creeps up if the display slows, snaps down
      const dt = lastFrame ? Math.min(0.1, gap / 1000) : 0;
      lastFrame = now;
      const busy = updateNetwork(now);
      traffic.step(dt);
      frame++;

      const c = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
      origin = { x: c.x, y: c.y };
      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      camera.projectionMatrix.copy(mainMatrix).multiply(shift.makeTranslation(origin.x, origin.y, 0));
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      haveView = true;

      let n = 0;
      for (const car of traffic.cars) {
        if (n >= MAX_CARS) break;
        carPose(car, pose, dt);
        // The ground under it, looked up every so often (cars move a few metres between looks) and eased in.
        if (car.h === undefined || (frame + car.id) % HEIGHT_EVERY === 0) {
          const h = map.queryTerrainElevation([lonOf(pose.x), latOf(pose.y)]);
          if (h != null) car.h = car.h === undefined ? h : car.h + (h - car.h) * 0.5;
        }
        const perM = car.road.perM;
        const lengthScale = car.len / CAR_LENGTH_M;
        // Model axes in Mercator space (x east, y south, z up): side, up, nose.
        colX.set(-pose.fy * perM, pose.fx * perM, 0);
        colY.set(0, 0, perM);
        colZ.set(pose.fx * perM * lengthScale, pose.fy * perM * lengthScale, 0);
        basis.makeBasis(colX, colY, colZ).setPosition(pose.x - origin.x, pose.y - origin.y, ((car.h ?? 0) + 0.12) * perM);
        mesh.setMatrixAt(n, basis);
        mesh.setColorAt(n, PALETTE[car.colour % PALETTE.length]);
        n++;
      }
      mesh.count = n;
      shown = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

      renderer.resetState();
      renderer.render(scene, camera);

      // Keep the cars moving. Nothing to animate: no extra frames (map moves and tile loads still draw).
      if (n > 0) askForFrame();
      else if (busy && !removed) setTimeout(() => !removed && map.triggerRepaint(), CHECK_MS + 30);
    },

    carCount: () => shown,
  };
}

function parseKey(key: string): TileId {
  const [z, x, y] = key.split("/").map(Number);
  return { z, x, y };
}
