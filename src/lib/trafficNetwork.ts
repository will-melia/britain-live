// The road network the simulated cars drive on, built from the OpenFreeMap road lines the map already
// loads. Pure code: no map, no browser. Cars are an illustration, not a data feed.

export type LonLat = [number, number];
export type TileId = { z: number; x: number; y: number };

// One road line as the vector tile carries it.
export type RoadFeature = {
  cls: string;
  subclass?: string;
  access?: string;
  brunnel?: string;
  oneway: number; // 1 = start to end only, -1 = end to start only, 0 = both ways
  ramp: number;
  coords: LonLat[];
  tile: TileId;
};

// Spherical Mercator, as MapLibre uses: x east and y south, both 0..1 over the world.
export const mercX = (lon: number) => (180 + lon) / 360;
export const mercY = (lat: number) =>
  (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
export const lonOf = (x: number) => x * 360 - 180;
export const latOf = (y: number) => (360 / Math.PI) * Math.atan(Math.exp(((180 - y * 360) * Math.PI) / 180)) - 90;

const EARTH_M = 2 * Math.PI * 6371008.8;
// Mercator units in one metre at this y. Mercator is conformal, so this holds in every direction.
export const unitsPerMetre = (y: number) => 1 / (EARTH_M * Math.cos((latOf(y) * Math.PI) / 180));

// Width, speed and traffic density by road class. The tiles carry no lane counts, so width matches what
// the map draws (streetStyle.ts). density is cars per kilometre in each direction.
const CLASSES: Record<string, { width: number; speed: number; density: number }> = {
  motorway: { width: 22, speed: 29, density: 14 },
  trunk: { width: 16, speed: 24, density: 12 },
  primary: { width: 13, speed: 19, density: 12 },
  secondary: { width: 11, speed: 15, density: 10 },
  tertiary: { width: 9, speed: 13, density: 8 },
  minor: { width: 7, speed: 11, density: 5 },
  service: { width: 4, speed: 5, density: 2 },
};
const RAMP = { width: 7, speed: 15, density: 6 };
// Service roads that are car-park aisles and driveways, not through roads.
const NOT_THROUGH = new Set(["parking_aisle", "driveway", "drive-through"]);
const MIN_PIECE_M = 2;

export const ROAD_CLASSES = Object.keys(CLASSES);

export type Road = {
  id: string;
  cls: string;
  xs: Float64Array; // Mercator x of each vertex
  ys: Float64Array;
  cum: Float64Array; // metres from the start to each vertex
  length: number; // metres
  perM: number; // Mercator units per metre
  width: number; // carriageway, metres
  speed: number; // metres per second
  density: number; // cars per kilometre per direction
  oneway: 0 | 1 | -1;
  box: [number, number, number, number]; // Mercator x0, y0, x1, y1
};

export type NodeRef = { road: Road; i: number };
export type Network = { roads: Road[]; byId: Map<string, Road>; nodes: Map<number, NodeRef[]> };

// Vertices closer than this (about 0.3 m) count as the same junction.
const CELL = 1.2e-8;
const cellKey = (ix: number, iy: number) => ix * 67108864 + iy;
export const nodeKey = (x: number, y: number) => cellKey(Math.round(x / CELL), Math.round(y / CELL));

// Every road vertex at this point, or within a cell of it.
export function refsAt(net: Network, x: number, y: number): NodeRef[] {
  const ix = Math.round(x / CELL);
  const iy = Math.round(y / CELL);
  const out: NodeRef[] = [];
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      const refs = net.nodes.get(cellKey(ix + dx, iy + dy));
      if (refs) out.push(...refs);
    }
  return out;
}

type Pt = [number, number];
type Rect = { x0: number; x1: number; y0: number; y1: number };

// Liang-Barsky: the part of a segment inside the rectangle, and how far along it starts and ends.
function clipSegment(a: Pt, b: Pt, r: Rect) {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const p = [-dx, dx, -dy, dy];
  const q = [a[0] - r.x0, r.x1 - a[0], a[1] - r.y0, r.y1 - a[1]];
  for (let k = 0; k < 4; k++) {
    if (p[k] === 0) {
      if (q[k] < 0) return null;
    } else {
      const t = q[k] / p[k];
      if (p[k] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return { a: [a[0] + t0 * dx, a[1] + t0 * dy] as Pt, b: [a[0] + t1 * dx, a[1] + t1 * dy] as Pt, t0, t1 };
}

// Tiles carry a margin of road beyond their edge, so neighbours overlap. Each tile keeps only its own area.
export function clipToRect(pts: Pt[], r: Rect): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] | null = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const seg = clipSegment(pts[i], pts[i + 1], r);
    if (!seg) {
      cur = null;
      continue;
    }
    if (!cur || seg.t0 > 0) {
      cur = [seg.a];
      out.push(cur);
    }
    cur.push(seg.b);
    if (seg.t1 < 1) cur = null;
  }
  return out;
}

// The parts of a line that lie outside every one of the rectangles.
export function clipOut(pts: Pt[], holes: Rect[]): Pt[][] {
  if (!holes.length) return [pts];
  const out: Pt[][] = [];
  let cur: Pt[] | null = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const inside: [number, number][] = [];
    for (const h of holes) {
      const c = clipSegment(a, b, h);
      if (c) inside.push([c.t0, c.t1]);
    }
    inside.sort((p, q) => p[0] - q[0]);
    const keep: [number, number][] = [];
    let t = 0;
    for (const [s, e] of inside) {
      if (s > t) keep.push([t, s]);
      t = Math.max(t, e);
    }
    if (t < 1) keep.push([t, 1]);
    if (!keep.length) cur = null;
    for (const [s, e] of keep) {
      if (e - s < 1e-9) continue;
      const at = (u: number): Pt => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      if (!cur || s > 0) {
        cur = [at(s)];
        out.push(cur);
      }
      cur.push(at(e));
      if (e < 1) cur = null;
    }
  }
  return out;
}

export function tileRect(t: TileId): Rect {
  const n = 2 ** t.z;
  return { x0: t.x / n, x1: (t.x + 1) / n, y0: t.y / n, y1: (t.y + 1) / n };
}

function spec(f: RoadFeature) {
  if (f.brunnel === "tunnel") return null; // underground: not drawn, so no cars
  if (f.access === "no" || f.access === "private") return null;
  const base = CLASSES[f.cls];
  if (!base) return null;
  if (f.cls === "service" && f.subclass && NOT_THROUGH.has(f.subclass)) return null;
  return f.ramp ? RAMP : base;
}

export function buildNetwork(features: RoadFeature[]): Network {
  const roads: Road[] = [];
  const byId = new Map<string, Road>();
  const nodes = new Map<number, NodeRef[]>();
  const seen = new Set<string>();
  // Tiles of several zoom levels are loaded at once (coarse ones stay until finer ones arrive). Where a finer
  // tile is loaded, it replaces the coarser one under it, so no road is there twice.
  const tiles = new Map<string, TileId>();
  for (const f of features) tiles.set(`${f.tile.z}/${f.tile.x}/${f.tile.y}`, f.tile);
  const holesOf = new Map<string, Rect[]>();
  for (const [key, t] of tiles) {
    const holes: Rect[] = [];
    for (const u of tiles.values()) {
      if (u.z <= t.z) continue;
      const shift = 2 ** (u.z - t.z);
      if (Math.floor(u.x / shift) === t.x && Math.floor(u.y / shift) === t.y) holes.push(tileRect(u));
    }
    holesOf.set(key, holes);
  }
  for (const f of features) {
    const s = spec(f);
    if (!s || f.coords.length < 2) continue;
    const pts = f.coords.map(([lon, lat]): Pt => [mercX(lon), mercY(lat)]);
    const holes = holesOf.get(`${f.tile.z}/${f.tile.x}/${f.tile.y}`) ?? [];
    const pieces = clipToRect(pts, tileRect(f.tile)).flatMap((piece) => clipOut(piece, holes));
    pieces.forEach((piece, n) => {
      const first = piece[0];
      const id = `${f.tile.z}/${f.tile.x}/${f.tile.y}/${Math.round(first[0] / CELL)}/${Math.round(first[1] / CELL)}/${f.cls}/${n}`;
      if (seen.has(id)) return; // the same line twice, from a duplicated tile
      const perM = unitsPerMetre(first[1]);
      const xs = new Float64Array(piece.length);
      const ys = new Float64Array(piece.length);
      const cum = new Float64Array(piece.length);
      for (let i = 0; i < piece.length; i++) {
        xs[i] = piece[i][0];
        ys[i] = piece[i][1];
        if (i) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]) / perM;
      }
      const length = cum[piece.length - 1];
      if (length < MIN_PIECE_M) return;
      seen.add(id);
      const road: Road = {
        id,
        cls: f.cls,
        xs,
        ys,
        cum,
        length,
        perM,
        width: s.width,
        speed: s.speed,
        density: s.density,
        oneway: f.oneway === 1 ? 1 : f.oneway === -1 ? -1 : 0,
        box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      };
      roads.push(road);
      byId.set(id, road);
      for (let i = 0; i < piece.length; i++) {
        const key = nodeKey(xs[i], ys[i]);
        const list = nodes.get(key);
        if (list) list.push({ road, i });
        else nodes.set(key, [{ road, i }]);
      }
    });
  }
  return { roads, byId, nodes };
}

export const emptyNetwork = (): Network => ({ roads: [], byId: new Map(), nodes: new Map() });
