import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import {
  buildTileRoads,
  joinTiles,
  lonOf,
  latOf,
  mercX,
  mercY,
  ROAD_CLASSES,
  tileKey,
  type RoadFeature,
  type Road,
  type TileId,
} from "@/lib/trafficNetwork";
import { BuiltUpMap, BUILT_LANDUSE, type Pt } from "@/lib/builtUp";
import { BusStopIndex, type BusStopPoint, type RoadStop } from "@/lib/busStops";
import { londonLevel } from "@/lib/speedLimits";
import { buildStopModels, STOP_PLATE_LONDON, STOP_PLATE_OTHER } from "./busStopModels";
import { bridgeSpans, deckHeight, type Span } from "@/lib/bridges";
import { trafficDemand } from "@/lib/trafficDemand";
import { carPose, lampLevels, MAX_CARS, pointAt, Traffic, VEHICLES, VEHICLE_KINDS, type LampLevels, type Pose, type VehicleKind } from "@/lib/trafficSim";
import { RealTrafficOverlay, type RealData } from "@/lib/trafficRealApply";
import { BusRouteOverlay } from "@/lib/busRouteMatch";
import { createBusBlinds } from "./busBlinds";
import { buildVehicleModel, VEHICLE_COLOURS } from "./trafficVehicleModels";
import { createJunctionDisplay } from "./trafficSignalModels";
import { DECK_COLOURS, edgesM } from "./streetStyle";
import { buildTileTramLines, joinTramLines, type TramLine } from "@/lib/trafficTrams";
import { RoadUsers } from "./trafficRoadUsersLayer";

export const TRAFFIC_LAYER = "traffic-3d";
const MAX_STOPS = 600; // bus stops drawn at once
const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0); // an instance that is not there
// Below this zoom cars would be a few pixels long, so none are simulated or drawn.
export const TRAFFIC_MIN_ZOOM = 16;

const SOURCE = "openmaptiles";
const SOURCE_LAYER = "transportation";
const M_PER_PX_Z0 = 78271.517;
const CHECK_MS = 250; // how often to look at which road cells the view needs
const MAX_RADIUS_M = 1200; // cars run at most this far from the view's centre
const MAINTAIN_MS = 600; // how often to drop far cars and top up the rest
// Roads are kept in cells of this tile zoom (about 380 m across in Britain), whatever zoom the map's own
// tiles are loaded at. Every map tile is cut from the same z14 data, so a cell's roads never change.
const CELL_Z = 16;
const FULL_DETAIL_Z = 14; // the road tiles' own deepest zoom (OpenFreeMap), if the source does not say
const MAX_SOURCE_Z = 22; // deepest map tile looked for when piecing a cell together from smaller ones
const BUILD_MS = 4; // time per frame for building new cells
const KEEP_CELLS = 400; // cells kept in memory once built
const KEEP_DECODED = 60; // read map tiles kept between frames while cells are built
const TARGET_FPS = 60; // the cars' frame rate cap, on displays faster than this
const HEIGHT_EVERY = 20; // frames between ground-height lookups for each car
const HEIGHT_MAX_AGE_MS = 1000; // and never longer than this between them, however slow the frames
const HEIGHT_EASE_PER_S = 4; // how fast the drawn height follows the last lookup, so cars glide over bumps, not hop
// Bridge decks: level between where each bridge meets the ground (see bridges.ts), drawn as slabs.
const DECK_TOP_M = 0.3; // the deck's surface above the ground at its ends, to stay clear of the terrain
const DECK_DEPTH_M = 1.4; // the slab's thickness, seen from the side
const DECK_SIDE = new THREE.Color("#8d8a83");
const DECK_UNDER = new THREE.Color("#5f5d58");
const DECK_NIGHT = 0.22; // how bright a deck is at full night
const DECK_HEIGHTS_MS = 1000; // how often the ground at each bridge's ends is looked up again (finer terrain loads)

// Night look. All of it is driven by one number (0 = day, 1 = full night) that the map's clock gives, and is
// free in daylight: the lamp glow is one emissive term in the shader, the beams are one extra draw call that is
// skipped until the headlights come on, and the body darkening is just the two scene lights turned down.
const AMBIENT_DAY = 2.2;
const AMBIENT_NIGHT = 0.85;
const SUN_DAY = 2.2;
const SUN_NIGHT = 0.4;
const NIGHT_TINT = { r: 0.66, g: 0.74, b: 1 }; // the ambient light's colour at full night, cool and dim
const BEAM_MIN = 0.02; // below this the beams are not drawn at all
const BEAM_LEN_M = 13;
const BEAM_LEN_BIKE_M = 8;
const BEAM_LIFT_M = 0.2; // above the road, to stay clear of it in the depth buffer
// At night the lamps are drawn bigger than life, so head and tail lights show from a distance.
const LAMP_W_M = 0.34;
const LAMP_MIN_PX = 2.6;
const LAMP_MAX_SCALE = 4;

// The roads, and the tram and light rail lines (class "transit") the trams run on.
const ROAD_FILTER: maplibregl.FilterSpecification = ["match", ["get", "class"], [...ROAD_CLASSES, "transit"], true, false];
// What else is read from the same tiles: bus stops (poi), built-up land (landuse) and buildings, for the bus
// stops and speed limits. Nothing is fetched for them: they are in the tiles the map already has.
const BUS_FILTER: maplibregl.FilterSpecification = ["all", ["==", ["get", "class"], "bus"], ["==", ["get", "subclass"], "bus_stop"]];
const LANDUSE_FILTER: maplibregl.FilterSpecification = ["match", ["get", "class"], BUILT_LANDUSE, true, false];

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

// A feature's rings or points in Mercator, from the tile's own coordinates when MapLibre exposes them, else GeoJSON.
function featureRings(f: maplibregl.GeoJSONFeature, tile: TileId): Pt[][] {
  const vt = (f as unknown as { _vectorTileFeature?: VtFeature })._vectorTileFeature;
  if (vt?.loadGeometry) {
    const extent = vt.extent ?? 4096;
    const n = 2 ** tile.z;
    return vt.loadGeometry().map((ring) => ring.map((p): Pt => [(tile.x + p.x / extent) / n, (tile.y + p.y / extent) / n]));
  }
  const g = f.geometry;
  const ll = (c: number[]): Pt => [mercX(c[0]), mercY(c[1])];
  if (g.type === "Point") return [[ll(g.coordinates)]];
  if (g.type === "Polygon") return g.coordinates.map((ring) => ring.map(ll));
  if (g.type === "MultiPolygon") return g.coordinates.flatMap((poly) => poly.map((ring) => ring.map(ll)));
  return [];
}

// Reads the built-up land, buildings and bus stops of one map tile into the shared indexes.
function readArea(
  tile: TileId,
  query: (layer: string, filter?: maplibregl.FilterSpecification) => maplibregl.GeoJSONFeature[],
  built: BuiltUpMap,
  stops: BusStopIndex,
) {
  const key = tileKey(tile);
  if (built.hasTile(key) && stops.hasTile(key)) return;
  const landuse = query("landuse", LANDUSE_FILTER).map((f) => featureRings(f, tile)).filter((r) => r.length);
  const buildings: Pt[] = [];
  for (const f of query("building")) {
    const ring = featureRings(f, tile)[0];
    if (ring?.length) buildings.push(ring[0]);
  }
  built.addTile(key, landuse, buildings);
  const points: BusStopPoint[] = [];
  for (const f of query("poi", BUS_FILTER)) {
    const p = featureRings(f, tile)[0]?.[0];
    if (p) points.push({ x: p[0], y: p[1], name: typeof f.properties.name === "string" ? f.properties.name : undefined });
  }
  stops.addTile(key, points);
}

function toRoadFeatures(features: maplibregl.GeoJSONFeature[], tile: TileId): RoadFeature[] {
  const out: RoadFeature[] = [];
  for (const f of features) {
    const p = f.properties;
    for (const line of featureLines(f, tile))
      out.push({
        cls: p.class,
        subclass: p.subclass,
        service: p.service,
        access: p.access,
        brunnel: p.brunnel,
        expressway: Number(p.expressway) === 1,
        maxspeed: p.maxspeed, // OpenFreeMap's tiles have none; used if a tile ever does
        oneway: Number(p.oneway) || 0,
        ramp: Number(p.ramp) || 0,
        coords: line.coords,
        xy: line.xy,
        tile,
      });
  }
  return out;
}

export type TrafficLayer = maplibregl.CustomLayerInterface & {
  carCount: () => number;
  // For measuring (scripts and the console): what is being simulated, and the time the last frames spent here.
  stats: () => { cars: number; onScreen: number; standing: number; gaveUp: number; frames: number; stepMs: number; renderMs: number };
  // The night level 0..1 (0 = day): lamps, beams and the dimmer, cooler light on the bodies follow it.
  setNight: (night: number) => void;
  // Whether bridge decks are drawn (they stand in for the map's own bridge roads, so they follow the Roads toggle).
  setDecks: (on: boolean) => void;
  // Real incidents and measured speeds that shape the simulated roads (see trafficRealApply.ts). Parts not given are kept.
  setRealTraffic: (data: Partial<RealData>) => void;
  // How far the map's clock is from the real time (the Day / Night previews), so traffic demand follows the time shown.
  setClockOffset: (ms: number) => void;
};

// One soft wedge of light on the ground, nose along +Z from 0 to 1, bright at the vehicle and fading to
// nothing (black adds nothing under additive blending, so the fade is in the vertex colours).
function beamGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const near = 0.45;
  const far = 1.5;
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-near, 0, 0, near, 0, 0, far, 0, 1, -far, 0, 1]), 3));
  const lit = [0.32, 0.27, 0.15];
  g.setAttribute("color", new THREE.BufferAttribute(new Float32Array([...lit, ...lit, 0, 0, 0, 0, 0, 0]), 3));
  g.setIndex([0, 2, 1, 0, 3, 2]); // wound to face up (+Y here, which the instance basis turns to up on the map)
  return g;
}

// Adds the lamp glow to the standard material: each model's lamp vertices (attribute "lamp": 1 head, 2 tail) glow
// by a level that is the same for every vehicle (uHead, uTail) plus, for tail lamps, the vehicle's own brake
// level (the per-instance attribute "brake"). The glow is added to the emissive term, so the instance's body
// colour does not tint it, and lamp vertices keep their own colour.
// Lamp 3 is an emergency light: it flashes blue (alternating between the two sides of the vehicle) at all hours,
// by the clock uFlash (seconds).
type LampUniforms = { uHead: { value: number }; uTail: { value: number }; uFlash: { value: number }; uLampSize: { value: number } };
function addLampGlow(material: THREE.MeshStandardMaterial, uniforms: LampUniforms) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLampSize = uniforms.uLampSize;
    shader.uniforms.uHead = uniforms.uHead;
    shader.uniforms.uTail = uniforms.uTail;
    shader.uniforms.uFlash = uniforms.uFlash;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute float lamp;
        attribute float brake;
        attribute vec3 lampAt;
        uniform float uLampSize;
        uniform float uHead;
        uniform float uTail;
        uniform float uFlash;
        varying vec3 vLamp;`,
      )
      .replace(
        "#include <color_vertex>",
        `#include <color_vertex>
        vLamp = vec3(0.0);
        if (lamp > 0.5) {
          vColor.rgb = color.rgb;
          if (lamp < 1.5) vLamp = vec3(1.0, 0.92, 0.72) * (uHead * 2.2);
          else if (lamp < 2.5) vLamp = vec3(1.0, 0.07, 0.04) * (min(1.0, uTail + brake) * 2.4);
          else {
            float on = step(0.0, sin(uFlash * 14.0 + (position.x > 0.0 ? 0.0 : 3.14159)));
            vLamp = vec3(0.12, 0.38, 1.0) * (0.25 + 3.2 * on);
          }
        }`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        if (lamp > 0.5 && lamp < 2.5) transformed = lampAt + (transformed - lampAt) * uLampSize;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n        varying vec3 vLamp;`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n        totalEmissiveRadiance += vLamp;`);
  };
}

// The decks of these bridges as one mesh: a road surface (tarmac between two pavement strips) on top of a
// slab with sides and an underside. Positions are relative to `anchor` (Mercator), so float32 keeps them exact.
// heightAt gives the deck surface's height in metres at a point, or null where it is not known (left out).
function deckGeometry(spans: Span[], heightAt: (span: Span, x: number, y: number) => number | null, anchor: { x: number; y: number }) {
  const pos: number[] = [];
  const col: number[] = [];
  const tarmac = new THREE.Color(DECK_COLOURS.tarmac);
  const edge = new THREE.Color(DECK_COLOURS.edge);
  const quad = (a: number[], b: number[], c: number[], d: number[], colour: THREE.Color) => {
    for (const p of [a, b, c, a, c, d]) {
      pos.push(...p);
      col.push(colour.r, colour.g, colour.b);
    }
  };
  for (const span of spans)
    for (const road of span.roads) {
      const n = road.xs.length;
      const hs: number[] = [];
      for (let i = 0; i < n; i++) {
        const h = heightAt(span, road.xs[i], road.ys[i]);
        if (h == null) break;
        hs.push(h);
      }
      if (hs.length < n) continue;
      const perM = road.perM;
      const tar = (road.drawWidth / 2) * perM;
      const cas = ((road.drawWidth + edgesM(road.cls)) / 2) * perM;
      // Each vertex's sideways direction, mitred at bends so the strips meet.
      const side: [number, number][] = [];
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(n - 1, i + 1);
        let dx = road.xs[b] - road.xs[a];
        let dy = road.ys[b] - road.ys[a];
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        let k = 1;
        if (i > 0 && i < n - 1) {
          const sx = road.xs[i + 1] - road.xs[i];
          const sy = road.ys[i + 1] - road.ys[i];
          const sl = Math.hypot(sx, sy) || 1;
          k = 1 / Math.max(0.5, (dx * sx + dy * sy) / sl);
        }
        side.push([-dy * k, dx * k]);
      }
      const at = (i: number, off: number, h: number) => [
        road.xs[i] - anchor.x + side[i][0] * off,
        road.ys[i] - anchor.y + side[i][1] * off,
        h * perM,
      ];
      for (let i = 0; i + 1 < n; i++) {
        const j = i + 1;
        const top = (k: number, off: number) => at(k, off, hs[k]);
        const low = (k: number, off: number) => at(k, off, hs[k] - DECK_DEPTH_M);
        quad(top(i, -cas), top(j, -cas), top(j, -tar), top(i, -tar), edge);
        quad(top(i, -tar), top(j, -tar), top(j, tar), top(i, tar), tarmac);
        quad(top(i, tar), top(j, tar), top(j, cas), top(i, cas), edge);
        quad(top(i, -cas), low(i, -cas), low(j, -cas), top(j, -cas), DECK_SIDE);
        quad(top(i, cas), top(j, cas), low(j, cas), low(i, cas), DECK_SIDE);
        quad(low(i, -cas), low(i, cas), low(j, cas), low(j, -cas), DECK_UNDER);
      }
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return g;
}

export function createTrafficLayer(): TrafficLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const traffic = new Traffic();
  const real = new RealTrafficOverlay();
  // London's bus routes, read from our own server for the tiles round the view (busRouteMatch.ts).
  const busRoutes = new BusRouteOverlay(() => {
    if (removed) return;
    busRoutes.apply(traffic.net);
    traffic.addBuses();
    map.triggerRepaint();
  });
  traffic.busRoutes = busRoutes.index;
  traffic.routesFull = () => busRoutes.full;
  let blinds: ReturnType<typeof createBusBlinds> | null = null; // route numbers on the buses
  // One InstancedMesh per vehicle kind: six draw calls at most, however many vehicles there are.
  type Slot = { kind: VehicleKind; mesh: THREE.InstancedMesh; count: number; brake: THREE.InstancedBufferAttribute };
  const slots: Slot[] = [];
  const slotOf = {} as Record<VehicleKind, Slot>;
  let material: THREE.MeshStandardMaterial | null = null;
  let roadUsers: RoadUsers | null = null; // the pedestrians and trams
  let beams: THREE.InstancedMesh | null = null;
  let beamMaterial: THREE.MeshBasicMaterial | null = null;
  const lampUniforms = { uHead: { value: 0 }, uTail: { value: 0 }, uFlash: { value: 0 }, uLampSize: { value: 1 } };
  const lamps: LampLevels = { head: 0, tail: 0 };
  let night = 0;
  let clockOffsetMs = 0;
  // Time of day (measured traffic and the demand profile) follows the clock shown; live incidents only near real time.
  const shownMs = () => Date.now() + clockOffsetMs;
  const applyReal = () => real.apply(traffic.net, new Date(shownMs()), new Date());
  let removed = false;
  let frames = 0; // frames drawn, and the total time they took (see stats)
  let stepTotal = 0;
  let renderTotal = 0;
  let junctionDisplay: ReturnType<typeof createJunctionDisplay> | null = null;

  // Bus stops in the current network, drawn as a post with a flag and, at some, a shelter.
  type StopMeshes = { pole: THREE.InstancedMesh; plate: THREE.InstancedMesh; shelter: THREE.InstancedMesh };
  let stopMeshes: StopMeshes | null = null;
  let stopMaterial: THREE.MeshStandardMaterial | null = null;
  let shelterMaterial: THREE.MeshStandardMaterial | null = null;
  let stopList: (RoadStop & { height?: number; shelter: boolean; london: boolean })[] = [];
  const stopMatrix = new THREE.Matrix4();
  const stopX = new THREE.Vector3();
  const stopY = new THREE.Vector3();
  const stopZ = new THREE.Vector3();
  const plateRed = new THREE.Color(STOP_PLATE_LONDON);
  const plateBlue = new THREE.Color(STOP_PLATE_OTHER);

  // Every stop post in the network once (a two-way road's stop on each side is a post of its own).
  function collectStops(net: { roads: Road[] }) {
    const seen = new Set<string>();
    stopList = [];
    for (const road of net.roads)
      for (const st of road.stops ?? []) {
        const k = `${st.x}/${st.y}`;
        if (seen.has(k) || stopList.length >= MAX_STOPS) continue;
        seen.add(k);
        stopList.push({
          ...st,
          shelter: Math.floor(st.x * 1e7) % 100 < 45,
          london: londonLevel(lonOf(st.x), latOf(st.y)) > 0,
        });
      }
  }

  // Bridges in the current network, the ground height at each one's ends (by span key), and their decks.
  let spans: Span[] = [];
  let spanOf = new Map<Road, Span>();
  const endHeights = new Map<string, (number | null)[]>();
  let lastDeckHeights = -Infinity;
  let decksDirty = false;
  let decksOn = true;
  let deckMesh: THREE.Mesh | null = null;
  let deckMaterial: THREE.MeshBasicMaterial | null = null;
  let deckAnchor = { x: 0, y: 0 };
  const deckAt = (span: Span, x: number, y: number) => {
    const h = deckHeight(span.ends, endHeights.get(span.key) ?? [], x, y);
    return h == null ? null : h + DECK_TOP_M;
  };

  // Looks up the ground at the bridges' ends again now and then (the terrain gets finer as it loads), and
  // rebuilds the deck mesh when the bridges or those heights changed.
  function updateDecks(now: number) {
    if (now - lastDeckHeights > DECK_HEIGHTS_MS) {
      lastDeckHeights = now;
      for (const span of spans) {
        const hs = span.ends.map(([x, y]) => map.queryTerrainElevation([lonOf(x), latOf(y)]) ?? null);
        const old = endHeights.get(span.key);
        if (!old || old.length !== hs.length || hs.some((h, i) => (h == null) !== (old[i] == null) || Math.abs((h ?? 0) - (old[i] ?? 0)) > 0.05))
          decksDirty = true;
        endHeights.set(span.key, hs);
      }
    }
    if (!decksDirty || !deckMesh) return;
    decksDirty = false;
    const first = spans[0]?.roads[0];
    deckAnchor = first ? { x: first.xs[0], y: first.ys[0] } : { x: 0, y: 0 };
    deckMesh.geometry.dispose();
    deckMesh.geometry = deckGeometry(spans, deckAt, deckAnchor);
  }

  // Road cells: built once, kept (what a cell holds never changes, whichever map tiles it was read from). A cell
  // only part loaded (zoomed in close, MapLibre loads small tiles near the camera, so the cells round the view
  // are never fully loaded) is built from the part it has, and built again as more of it loads: road ids are
  // stable, so vehicles carry on along the new copy (Traffic.setNetwork).
  type Cell = { roads: Road[]; trams: TramLine[]; used: number; done: boolean; sig: string; ver: number };
  const cellRoads = new Map<string, Cell>();
  let cellVer = 0;
  const decoded = new Map<string, RoadFeature[]>(); // a map tile's road lines, read while building cells
  const built = new BuiltUpMap(); // built-up land, from the tiles read so far (speed limits)
  const stopIndex = new BusStopIndex(); // bus stop posts, from the tiles read so far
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

  const ambient = new THREE.AmbientLight(0xffffff, AMBIENT_DAY);
  scene.add(ambient);
  const sun = new THREE.DirectionalLight(0xffffff, SUN_DAY);
  sun.position.set(-1, -1.5, 2);
  scene.add(sun);

  const mainMatrix = new THREE.Matrix4();
  const frustum = new THREE.Frustum();
  const bounds = new THREE.Sphere();
  const shift = new THREE.Matrix4();
  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const clip = new THREE.Vector4();
  const beamBasis = new THREE.Matrix4();
  const beamX = new THREE.Vector3();
  const beamZ = new THREE.Vector3();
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
  // the map is tilted. Measured to the screen's corners on the ground: on a tilted map the top corners are
  // two to four times further off than the bottom ones, and a radius from the screen size alone left the top
  // of the view past the loaded roads, where cars pulled up at the edge or vanished in plain sight.
  function viewRegion() {
    const centre = map.getCenter();
    const c = maplibregl.MercatorCoordinate.fromLngLat(centre);
    const canvas = map.getCanvas();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const mPerPx = (M_PER_PX_Z0 / 2 ** map.getZoom()) * Math.cos((centre.lat * Math.PI) / 180);
    let reach = Math.hypot(w, h) * mPerPx * 0.6;
    for (const corner of [[0, 0], [w, 0], [0, h], [w, h]] as [number, number][]) {
      const d = centre.distanceTo(map.unproject(corner));
      if (Number.isFinite(d)) reach = Math.max(reach, d * 1.05);
    }
    const radiusM = Math.min(MAX_RADIUS_M, Math.max(150, reach));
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
          const layerQuery = (layer: string, filter?: maplibregl.FilterSpecification) => {
            const list: maplibregl.GeoJSONFeature[] = [];
            tile.querySourceFeatures!(list, { ...params, sourceLayer: layer, filter });
            return list;
          };
          readArea(t, layerQuery, built, stopIndex);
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
    // The same tiles' other layers, for the speed limits and bus stops (read for every tile at once here).
    const area = new Map<string, Map<string, maplibregl.GeoJSONFeature[]>>();
    for (const [layer, filter] of [["poi", BUS_FILTER], ["landuse", LANDUSE_FILTER], ["building", undefined]] as const)
      for (const f of map.querySourceFeatures(SOURCE, { sourceLayer: layer, filter })) {
        const key = tileKey({ z: f._z, x: f._x, y: f._y } as TileId);
        const layers = area.get(key) ?? new Map();
        layers.set(layer, [...(layers.get(layer) ?? []), f]);
        area.set(key, layers);
      }
    for (const [key, { tile, list }] of byTile)
      out.set(key, () => {
        readArea(tile, (layer) => area.get(key)?.get(layer) ?? [], built, stopIndex);
        return toRoadFeatures(list, tile);
      });
    return out;
  }

  // The loaded map tiles that together cover a cell: the cell's own tile, a bigger one it lies in, or a full
  // set of smaller ones. Null if the cell is not fully loaded yet. Never a tile below the source's full-detail
  // zoom: those leave out small roads, and a cell is kept once built (the far edge of a tilted view loads them).
  function sourcesFor(cell: TileId, loaded: Map<string, unknown>): TileId[] | null {
    const fullZ = Math.min(cell.z, (map.getSource(SOURCE) as { maxzoom?: number } | undefined)?.maxzoom ?? FULL_DETAIL_Z);
    for (let z = cell.z; z >= fullZ; z--) {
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

  // The loaded tiles inside a cell, when it is not fully loaded: smaller ones only (bigger ones would cover it),
  // and none inside another that is also loaded, so no road is read twice.
  function partSourcesFor(cell: TileId, loaded: Map<string, unknown>): TileId[] {
    const inside: TileId[] = [];
    for (const key of loaded.keys()) {
      const [z, x, y] = key.split("/").map(Number);
      if (z <= cell.z || z > MAX_SOURCE_Z || x >> (z - cell.z) !== cell.x || y >> (z - cell.z) !== cell.y) continue;
      inside.push({ z, x, y });
    }
    const has = new Set(inside.map(tileKey));
    return inside.filter((t) => {
      for (let z = t.z - 1; z > cell.z; z--) if (has.has(tileKey({ z, x: t.x >> (t.z - z), y: t.y >> (t.z - z) }))) return false;
      return true;
    });
  }

  // Builds missing cells from the loaded tiles, for at most BUILD_MS a frame so a busy area never stalls one,
  // and builds part-loaded ones again once more of them has loaded. Returns true if some cells could still be
  // built next frame.
  function buildCells(missing: TileId[], start: number): boolean {
    const loaded = loadedTiles();
    let blocked = false;
    for (const cell of missing) {
      if (performance.now() - start > BUILD_MS) return true;
      const full = sourcesFor(cell, loaded);
      const sources = full ?? partSourcesFor(cell, loaded);
      if (!full) blocked = true;
      const sig = sources.map(tileKey).sort().join(" ");
      const old = cellRoads.get(tileKey(cell));
      if (!sources.length || (old && old.sig === sig)) continue;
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
      cellRoads.set(tileKey(cell), {
        roads: buildTileRoads(cell, features, { builtUp: built, stops: stopIndex }),
        trams: buildTileTramLines(cell, features),
        used: start,
        done: !!full,
        sig,
        ver: ++cellVer,
      });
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
    const missing = cells.filter((c) => !cellRoads.get(tileKey(c))?.done);
    waitingCells = missing.length > 0;
    let more = false;
    if (missing.length && tilesArrived) more = buildCells(missing, performance.now());

    const have = cells.map(tileKey).filter((k) => cellRoads.has(k));
    for (const k of have) cellRoads.get(k)!.used = now;
    const key = have
      .sort()
      .map((k) => `${k}@${cellRoads.get(k)!.ver}`)
      .join(",");
    if (key !== netKey) {
      netKey = key;
      const net = joinTiles(have.map((k) => cellRoads.get(k)!.roads));
      traffic.setNetwork(net);
      applyReal();
      busRoutes.apply(net);
      traffic.addBuses();
      collectStops(net);
      roadUsers?.setNetwork(net, joinTramLines(have.map((k) => cellRoads.get(k)!.trams)));
      ({ spans, spanOf } = bridgeSpans(net));
      const live = new Set(spans.map((s) => s.key));
      for (const k of endHeights.keys()) if (!live.has(k)) endHeights.delete(k);
      lastDeckHeights = -Infinity; // look up the new bridges' ends
      decksDirty = true;
      lastMaintain = -Infinity;
      forgetOldCells(new Set(have));
    }
    if (now - lastMaintain > MAINTAIN_MS) {
      lastMaintain = now;
      if (real.due(new Date(shownMs()), new Date())) applyReal();
      busRoutes.request(region);
      traffic.maintain(region, offScreen, trafficDemand(shownMs()));
      roadUsers?.maintain(now, region, map.getZoom(), offScreen);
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

  // Places the bus stops in view: each on the ground (looked up now and then, staggered like the cars'), its flag
  // facing along the road, its shelter on the pavement side.
  function drawStops(perM: number) {
    if (!stopMeshes) return;
    let n = 0;
    for (let i = 0; i < stopList.length; i++) {
      const st = stopList[i];
      if (offScreen(st.x, st.y)) continue;
      if (st.height === undefined || (frame + i) % 120 === 0) {
        const h = map.queryTerrainElevation([lonOf(st.x), latOf(st.y)]);
        if (h != null) st.height = h;
      }
      stopX.set(st.fy * st.side * perM, -st.fx * st.side * perM, 0);
      stopY.set(0, 0, perM);
      stopZ.set(st.fx * st.side * perM, st.fy * st.side * perM, 0);
      stopMatrix.makeBasis(stopX, stopY, stopZ).setPosition(st.x - origin.x, st.y - origin.y, (st.height ?? 0) * perM);
      stopMeshes.pole.setMatrixAt(n, stopMatrix);
      stopMeshes.plate.setMatrixAt(n, stopMatrix);
      stopMeshes.plate.setColorAt(n, st.london ? plateRed : plateBlue);
      stopMeshes.shelter.setMatrixAt(n, st.shelter ? stopMatrix : ZERO_MATRIX);
      n++;
    }
    for (const mesh of Object.values(stopMeshes)) {
      mesh.count = n;
      mesh.visible = n > 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (stopMeshes.plate.instanceColor) stopMeshes.plate.instanceColor.needsUpdate = true;
  }

  return {
    id: TRAFFIC_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2 });
      addLampGlow(material, lampUniforms);
      for (const kind of VEHICLE_KINDS) {
        const geometry = buildVehicleModel(kind).geometry;
        const brake = new THREE.InstancedBufferAttribute(new Float32Array(MAX_CARS), 1);
        brake.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute("brake", brake);
        const mesh = new THREE.InstancedMesh(geometry, material, MAX_CARS);
        mesh.frustumCulled = false;
        mesh.setColorAt(0, VEHICLE_COLOURS[kind][0]); // allocates the colour buffer before the first draw
        mesh.count = 0;
        mesh.visible = false;
        scene.add(mesh);
        const slot = { kind, mesh, count: 0, brake };
        slots.push(slot);
        slotOf[kind] = slot;
      }
      roadUsers = new RoadUsers(scene, material);
      traffic.crossings = roadUsers.crossings;
      traffic.trams = roadUsers.trams; // cars and trams give way to each other on shared streets
      // The headlight beams: one mesh, one instance per vehicle, drawn only while the lights are on.
      beamMaterial = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      beams = new THREE.InstancedMesh(beamGeometry(), beamMaterial, MAX_CARS);
      beams.frustumCulled = false;
      beams.count = 0;
      beams.visible = false;
      beams.renderOrder = 1; // after the vehicles
      scene.add(beams);
      // Two-sided: the slab's faces are not all wound the same way, and its underside shows from low down.
      deckMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      deckMesh = new THREE.Mesh(new THREE.BufferGeometry(), deckMaterial);
      deckMesh.frustumCulled = false;
      scene.add(deckMesh);
      junctionDisplay = createJunctionDisplay(scene);
      blinds = createBusBlinds(scene);
      // Bus stops: post, flag and shelter, one instanced mesh each.
      const models = buildStopModels();
      stopMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.3 });
      shelterMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.3, metalness: 0.1, transparent: true, opacity: 0.45, depthWrite: false });
      const makeStops = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
        const mesh = new THREE.InstancedMesh(geometry, material, MAX_STOPS);
        mesh.frustumCulled = false;
        mesh.count = 0;
        mesh.visible = false;
        scene.add(mesh);
        return mesh;
      };
      stopMeshes = {
        pole: makeStops(models.pole, stopMaterial),
        plate: makeStops(models.plate, stopMaterial),
        shelter: makeStops(models.shelter, shelterMaterial),
      };
      stopMeshes.plate.setColorAt(0, plateRed); // allocates the colour buffer before the first draw
      stopMeshes.shelter.renderOrder = 2; // after the opaque things, so it can show them through
      m.on("sourcedata", onSourceData);
    },

    onRemove(m) {
      removed = true;
      if (raf) cancelAnimationFrame(raf);
      m.off("sourcedata", onSourceData);
      for (const slot of slots) slot.mesh.geometry.dispose();
      roadUsers?.dispose();
      beams?.geometry.dispose();
      beamMaterial?.dispose();
      junctionDisplay?.dispose();
      blinds?.dispose();
      deckMesh?.geometry.dispose();
      deckMaterial?.dispose();
      if (stopMeshes) for (const mesh of Object.values(stopMeshes)) mesh.geometry.dispose();
      stopMaterial?.dispose();
      shelterMaterial?.dispose();
      material?.dispose();
      renderer.dispose();
    },

    render(_gl, args) {
      if (map.getZoom() < TRAFFIC_MIN_ZOOM) {
        lastFrame = 0;
        shown = 0;
        haveView = false;
        return;
      }
      const started = performance.now();
      // The display frame's own timestamp, so motion is even however long the map took to draw.
      const now = (document.timeline?.currentTime as number | null) ?? performance.now();
      const gap = lastFrame ? now - lastFrame : 0;
      if (gap > 4) frameMs = Math.min(frameMs * 1.002, gap); // creeps up if the display slows, snaps down
      const dt = lastFrame ? Math.min(0.1, gap / 1000) : 0;
      lastFrame = now;
      const busy = updateNetwork(now);
      updateDecks(now);
      traffic.setClock(Date.now() / 1000); // the lights run on wall time: the same for every visitor
      const stepStarted = performance.now();
      traffic.step(dt);
      roadUsers?.step(dt, traffic.cars, map.getZoom());
      stepTotal += performance.now() - stepStarted;
      frame++;

      const c = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
      origin = { x: c.x, y: c.y };
      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      camera.projectionMatrix.copy(mainMatrix).multiply(shift.makeTranslation(origin.x, origin.y, 0));
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      frustum.setFromProjectionMatrix(camera.projectionMatrix);
      haveView = true;

      // Night: the lamp levels, the scene lights, and whether the beams are drawn this frame.
      lampLevels(night, lamps);
      lampUniforms.uHead.value = lamps.head;
      lampUniforms.uTail.value = lamps.tail;
      lampUniforms.uFlash.value = (now / 1000) % 1000;
      const pxPerM = 2 ** map.getZoom() / (M_PER_PX_Z0 * Math.cos((map.getCenter().lat * Math.PI) / 180));
      const lampScale = Math.min(LAMP_MAX_SCALE, Math.max(1, LAMP_MIN_PX / (LAMP_W_M * pxPerM)));
      lampUniforms.uLampSize.value = 1 + (lampScale - 1) * lamps.head;
      ambient.intensity = AMBIENT_DAY + (AMBIENT_NIGHT - AMBIENT_DAY) * night;
      ambient.color.setRGB(1 + (NIGHT_TINT.r - 1) * night, 1 + (NIGHT_TINT.g - 1) * night, 1 + (NIGHT_TINT.b - 1) * night);
      sun.intensity = SUN_DAY + (SUN_NIGHT - SUN_DAY) * night;
      const withBeams = lamps.head > BEAM_MIN && beams !== null;
      if (deckMesh && deckMaterial) {
        deckMesh.visible = decksOn && spans.length > 0;
        deckMesh.position.set(deckAnchor.x - origin.x, deckAnchor.y - origin.y, 0);
        // Unlit, so dimmed and cooled by hand at night, to sit with the darkened roads either side.
        const dim = 1 - (1 - DECK_NIGHT) * night;
        deckMaterial.color.setRGB(dim * (1 + (NIGHT_TINT.r - 1) * night), dim * (1 + (NIGHT_TINT.g - 1) * night), dim);
      }
      if (beamMaterial) beamMaterial.color.setScalar(lamps.head * 0.8);

      // At a crawl (slow GPU, software rendering) "every so many frames" can be a minute, and cars sat metres under
      // terrain that had loaded since: then look every frame and take the height as it is.
      const slow = dt >= 0.1;
      for (const slot of slots) slot.count = 0;
      blinds?.begin();
      let n = 0;
      for (const car of traffic.cars) {
        if (n >= MAX_CARS) break;
        carPose(car, pose, dt);
        // The ground under it, looked up every so often (cars move a few metres between looks), and followed
        // a little every frame: a jump to each new lookup made cars hop up and down a few times a second.
        // On a bridge, the deck: the terrain there is the ground under it. Worked out every frame (it is cheap) and
        // taken as it is, so a car stays on a sloping deck instead of trailing below it.
        const span = car.road.bridge ? spanOf.get(car.road) : undefined;
        const deck = span ? deckAt(span, pose.x, pose.y) : null;
        if (deck != null) {
          car.groundH = deck - DECK_TOP_M;
          car.h = deck;
        } else {
          if (car.groundH === undefined || (frame + car.id) % HEIGHT_EVERY === 0 || now - (car.lookedAt ?? 0) > HEIGHT_MAX_AGE_MS) {
            car.lookedAt = now;
            const h = map.queryTerrainElevation([lonOf(pose.x), latOf(pose.y)]);
            if (h != null) car.groundH = h;
          }
          if (car.groundH !== undefined)
            car.h = slow || car.h === undefined ? car.groundH : car.h + (car.groundH - car.h) * (1 - Math.exp(-dt * HEIGHT_EASE_PER_S));
        }
        const perM = car.road.perM;
        // Off-screen vehicles still drive into view. Skip their meshes and lamps, keeping enough
        // room for the headlight beam to enter the frame before the vehicle does.
        bounds.center.set(pose.x - origin.x, pose.y - origin.y, ((car.h ?? 0) + 0.12) * perM);
        bounds.radius = (car.len / 2 + (withBeams ? BEAM_LEN_M : 5)) * perM;
        if (!frustum.intersectsSphere(bounds)) continue;
        const slot = slotOf[car.kind];
        const size = perM * pose.scale; // pose.scale drops to 0 as a vehicle stuck at a one-way end shrinks away
        const lengthScale = car.len / VEHICLES[car.kind].length;
        // Model axes in Mercator space (x east, y south, z up): side, up, nose. The models are right-handed, so
        // their +x is the vehicle's left: left of a heading (fx, fy) here is (fy, -fx). Pointing it right instead
        // mirrored every model, which turned it inside out (the near side culled, the far side's inside showing).
        colX.set(pose.fy * size, -pose.fx * size, 0);
        colY.set(0, 0, size);
        colZ.set(pose.fx * size * lengthScale, pose.fy * size * lengthScale, 0);
        basis.makeBasis(colX, colY, colZ).setPosition(bounds.center);
        const palette = VEHICLE_COLOURS[car.kind];
        slot.mesh.setMatrixAt(slot.count, basis);
        if (car.bus?.route) blinds?.add(car.bus.route, basis);
        slot.mesh.setColorAt(slot.count, palette[car.colour % palette.length]);
        // A cyclist's rear light is on at night, like a small steady lamp.
        slot.brake.array[slot.count] = car.kind === "cyclist" ? Math.max(car.brake, lamps.head * 0.8) : car.brake;
        if (withBeams) {
          // The wedge starts at the nose: sideways across the vehicle's width, along the ground the way it faces.
          const spec = VEHICLES[car.kind];
          const reach = (car.kind === "motorbike" || car.kind === "cyclist" ? BEAM_LEN_BIKE_M : BEAM_LEN_M) * size;
          const half = (car.len / 2) * size;
          beamX.set(colX.x * spec.width * 0.9, colX.y * spec.width * 0.9, 0);
          beamZ.set(pose.fx * reach, pose.fy * reach, 0);
          beamBasis.makeBasis(beamX, colY, beamZ).setPosition(
            pose.x - origin.x + pose.fx * half,
            pose.y - origin.y + pose.fy * half,
            ((car.h ?? 0) + BEAM_LIFT_M) * perM,
          );
          beams!.setMatrixAt(n, beamBasis);
        }
        slot.count++;
        n++;
      }
      shown = n;
      blinds?.end();
      roadUsers?.draw({
        dt,
        frame,
        zoom: map.getZoom(),
        origin,
        groundAt: (x, y) => map.queryTerrainElevation([lonOf(x), latOf(y)]) ?? null,
      });
      for (const { mesh, count, brake } of slots) {
        mesh.count = count;
        mesh.visible = count > 0;
        if (!count) continue;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        brake.needsUpdate = true;
      }
      if (beams) {
        beams.count = withBeams ? n : 0;
        beams.visible = withBeams && n > 0;
        if (withBeams) beams.instanceMatrix.needsUpdate = true;
      }

      junctionDisplay?.update({
        junctions: traffic.junctions(),
        control: traffic.control,
        centre: origin,
        radiusM: region.radiusM,
        origin,
        zoom: map.getZoom(),
        night,
        frame,
        groundAt: (x, y) => map.queryTerrainElevation([lonOf(x), latOf(y)]) ?? null,
      });
      drawStops(c.meterInMercatorCoordinateUnits());

      renderer.resetState();
      renderer.render(scene, camera);
      renderTotal += performance.now() - started;
      frames++;

      // Keep the cars moving. Nothing to animate: no extra frames (map moves and tile loads still draw).
      if (traffic.cars.length > 0 || (roadUsers && roadUsers.count.peds + roadUsers.count.trams > 0)) askForFrame();
      else if (busy && !removed) map.triggerRepaint();
    },

    carCount: () => shown,

    stats: () => {
      let onScreen = 0;
      let standing = 0;
      for (const car of traffic.cars) {
        const p = pointAt(car.road, car.s, [0, 0]);
        if (offScreen(p[0], p[1])) continue;
        onScreen++;
        if (car.v < 0.5) standing++;
      }
      const per = (total: number) => (frames ? total / frames : 0);
      return { cars: traffic.cars.length, onScreen, standing, gaveUp: traffic.gaveUp, frames, stepMs: per(stepTotal), renderMs: per(renderTotal) };
    },

    setNight(value) {
      night = Math.min(1, Math.max(0, value));
      if (map) map.triggerRepaint();
    },

    setClockOffset(ms) {
      clockOffsetMs = ms;
      lastMaintain = -Infinity; // follow the new time at the next frame
      if (map) map.triggerRepaint();
    },

    setDecks(on) {
      decksOn = on;
      if (map) map.triggerRepaint();
    },

    setRealTraffic(data) {
      if (data.incidents || data.corridors) real.setIncidents(data.incidents ?? [], data.corridors ?? []);
      if (data.sites) real.setSites(data.sites);
      applyReal();
      lastMaintain = -Infinity; // top the roads up to their new density soon
      if (map) map.triggerRepaint();
    },
  };
}
