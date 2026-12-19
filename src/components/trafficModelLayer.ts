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
const CHECK_MS = 250; // how often to look at which road cells the view needs
const MAINTAIN_MS = 600; // how often to drop far cars and top up the rest
// Roads are kept in cells of this tile zoom (about 380 m across in Britain), whatever zoom the map's own
// tiles are loaded at. Every map tile is cut from the same z14 data, so a cell's roads never change.
const CELL_Z = 16;
const MAX_SOURCE_Z = 22; // deepest map tile looked for when piecing a cell together from smaller ones
const BUILD_MS = 4; // time per frame for building new cells
const KEEP_CELLS = 400; // cells kept in memory once built
const KEEP_DECODED = 60; // read map tiles kept between frames while cells are built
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
  hasData?: () => boolean;
  latestFeatureIndex?: { rawTileData?: unknown };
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

  // Road cells: built once, kept (what a cell holds never changes, whichever map tiles it was read from).
  const cellRoads = new Map<string, { roads: Road[]; used: number }>();
  const decoded = new Map<string, RoadFeature[]>(); // a map tile's road lines, read while building cells
  let netKey = "";
  let tilesArrived = true;
  let waitingCells = false; // some cells near the view are not built yet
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

  // The road cells the region touches.
  function cellsFor(r: { x: number; y: number; radiusM: number; perM: number }): TileId[] {
    const n = 2 ** CELL_Z;
    const d = r.radiusM * 1.3 * r.perM;
    const out: TileId[] = [];
    for (let x = Math.floor((r.x - d) * n); x <= Math.floor((r.x + d) * n); x++)
      for (let y = Math.floor((r.y - d) * n); y <= Math.floor((r.y + d) * n); y++) out.push({ z: CELL_Z, x, y });
    // Nearest first, so the middle of the view fills first.
    const mid = (t: TileId) => Math.hypot((t.x + 0.5) / n - r.x, (t.y + 0.5) / n - r.y);
    return out.sort((p, q) => mid(p) - mid(q));
  }

  // The map tiles MapLibre has loaded for the roads, by tile key, each with a way to read its road lines.
  // MapLibre cuts its most detailed tiles (z14 on OpenFreeMap) into smaller ones near the camera, so these are
  // of mixed zooms. Reads one tile at a time where MapLibre allows it; else every tile through the public query.
  function loadedTiles(): Map<string, () => RoadFeature[]> {
    const out = new Map<string, () => RoadFeature[]>();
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
        const c = tile?.tileID?.canonical;
        // Only tiles with their data in: a cell built from an empty one would stay empty.
        if (!tile?.querySourceFeatures || !c || tile.hasData?.() === false || !tile.latestFeatureIndex?.rawTileData) continue;
        const t = { z: c.z, x: c.x, y: c.y };
        out.set(tileKey(t), () => {
          const found: maplibregl.GeoJSONFeature[] = [];
          tile.querySourceFeatures!(found, params);
          return toRoadFeatures(found, t);
        });
      }
      return out;
    }
    const byTile = new Map<string, { tile: TileId; list: maplibregl.GeoJSONFeature[] }>();
    for (const f of map.querySourceFeatures(SOURCE, { sourceLayer: SOURCE_LAYER, filter: ROAD_FILTER })) {
      const t = { z: f._z, x: f._x, y: f._y } as TileId;
      const key = tileKey(t);
      const entry = byTile.get(key);
      if (entry) entry.list.push(f);
      else byTile.set(key, { tile: t, list: [f] });
    }
    for (const [key, { tile, list }] of byTile) out.set(key, () => toRoadFeatures(list, tile));
    return out;
  }

  // The loaded map tiles that together cover a cell: the cell's own tile, a bigger one it lies in, or a full
  // set of smaller ones. Null if the cell is not fully loaded yet.
  function sourcesFor(cell: TileId, loaded: Map<string, unknown>): TileId[] | null {
    for (let z = cell.z; z >= 0; z--) {
      const up = { z, x: cell.x >> (cell.z - z), y: cell.y >> (cell.z - z) };
      if (loaded.has(tileKey(up))) return [up];
    }
    const down = (t: TileId): TileId[] | null => {
      if (loaded.has(tileKey(t))) return [t];
      if (t.z >= MAX_SOURCE_Z) return null;
      const out: TileId[] = [];
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const got = down({ z: t.z + 1, x: t.x * 2 + dx, y: t.y * 2 + dy });
        if (!got) return null;
        out.push(...got);
      }
      return out;
    };
    const out: TileId[] = [];
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const got = down({ z: cell.z + 1, x: cell.x * 2 + dx, y: cell.y * 2 + dy });
      if (!got) return null;
      out.push(...got);
    }
    return out;
  }

  // Builds missing cells from the loaded tiles, for at most BUILD_MS a frame so a busy area never stalls one.
  // Returns true if some cells could still be built next frame.
  function buildCells(missing: TileId[], start: number): boolean {
    const loaded = loadedTiles();
    let blocked = false;
    for (const cell of missing) {
      if (performance.now() - start > BUILD_MS) return true;
      const sources = sourcesFor(cell, loaded);
      if (!sources) {
        blocked = true;
        continue;
      }
      const features: RoadFeature[] = [];
      for (const t of sources) {
        const key = tileKey(t);
        let list = decoded.get(key);
        if (!list) {
          list = loaded.get(key)!();
          decoded.set(key, list);
        }
        for (const f of list) features.push(f);
      }
      cellRoads.set(tileKey(cell), { roads: buildTileRoads(cell, features), used: start });
    }
    // Read tiles are only needed while their cells are built; a later load brings them back.
    if (decoded.size > KEEP_DECODED) decoded.clear();
    if (blocked) tilesArrived = false; // wait for more tiles to load
    return false;
  }

  // Keeps the network in step with the view: builds new cells and swaps the network only when the set of
  // cells around the view changed. Returns true while there is still work that needs another frame.
  function updateNetwork(now: number): boolean {
    if (now - lastCheck < CHECK_MS) return tilesArrived && waitingCells;
    lastCheck = now;
    const r = viewRegion();
    region = { x: r.x, y: r.y, radiusM: r.radiusM };
    const cells = cellsFor(r);
    const missing = cells.filter((c) => !cellRoads.has(tileKey(c)));
    waitingCells = missing.length > 0;
    let more = false;
    if (missing.length && tilesArrived) more = buildCells(missing, performance.now());

    const have = cells.map(tileKey).filter((k) => cellRoads.has(k));
    for (const k of have) cellRoads.get(k)!.used = now;
    const key = have.sort().join(",");
    if (key !== netKey) {
      netKey = key;
      traffic.setNetwork(joinTiles(have.map((k) => cellRoads.get(k)!.roads)));
      lastMaintain = -Infinity;
      forgetOldCells(new Set(have));
    }
    if (now - lastMaintain > MAINTAIN_MS) {
      lastMaintain = now;
      traffic.maintain(region, offScreen);
    }
    if (more) lastCheck = -Infinity; // carry on next frame
    return more;
  }

  function forgetOldCells(keep: Set<string>) {
    if (cellRoads.size <= KEEP_CELLS) return;
    const old = [...cellRoads.entries()].filter(([k]) => !keep.has(k)).sort((a, b) => a[1].used - b[1].used);
    for (const [k] of old.slice(0, cellRoads.size - KEEP_CELLS)) cellRoads.delete(k);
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
      else if (busy && !removed) map.triggerRepaint();
    },

    carCount: () => shown,
  };
}
