// The road network the simulated cars drive on, built from the OpenFreeMap road lines the map already
// loads. Pure code: no map, no browser. Cars are an illustration, not a data feed.
//
// Roads are built one map tile at a time and kept: a tile's roads never change, so the network for the view
// is just the cached tiles around it joined together. Nothing is rebuilt while the map pans or tiles load.

import { roadLimit } from "./speedLimits.ts";
import { bindStops, type BusStopIndex, type RoadStop } from "./busStops.ts";
import type { BuiltUpMap } from "./builtUp.ts";
import type { RoadRoutes } from "./busRouteMatch.ts";

export type LonLat = [number, number];
export type TileId = { z: number; x: number; y: number };
type Pt = [number, number];

// One road line as the vector tile carries it.
export type RoadFeature = {
  cls: string;
  subclass?: string;
  service?: string; // for rail and transit lines: siding, yard, crossover and so on
  access?: string;
  brunnel?: string;
  expressway?: boolean; // one carriageway of a dual carriageway, as the tiles flag it
  maxspeed?: unknown; // the tile's own limit, if it ever has one (OpenFreeMap's do not)
  oneway: number; // 1 = start to end only, -1 = end to start only, 0 = both ways
  ramp: number;
  coords: LonLat[];
  xy?: Pt[]; // the same line already in Mercator, when the caller has it (saves the round trip)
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
// the map draws (streetStyle.ts). density is cars per kilometre in each direction. speed here is only the
// fallback: each road's speed comes from the UK limit rules in speedLimits.ts.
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
// One half of a dual carriageway is a one-way road, but the class widths above are for the whole road: drawn
// that wide, a dual carriageway came out twice its real width (the A303 was a slab 35 m across). So a one-way
// road of these classes is drawn at this width, in metres. Wide enough for the two lanes cars use on it.
export const ONEWAY_DRAW_WIDTH: Record<string, number> = { motorway: 14, trunk: 12, primary: 10 };
// Service roads that are car-park aisles and driveways, not through roads.
const NOT_THROUGH = new Set(["parking_aisle", "driveway", "drive-through"]);
const MIN_PIECE_M = 2;
// A road that ends this close to the side of another one meets it there: tiles often drop the shared point.
const JOIN_M = 1.5;
// When that meeting point is this close to an existing corner of the other road, use the corner.
const ON_VERTEX_M = 0.5;
// Tiles also split some junctions in two: the roads coming in end at one point and the roads going on start
// a metre or two away (seen at Trafalgar Square, 1.1 to 1.9 m). Road ends this close together are one junction.
const SPLIT_JUNCTION_M = 2.5;
// A wide one-way road with the other way's carriageway this close alongside is one half of a dual carriageway:
// its line is the middle of that half, not of the whole road, so it gets one lane, not two.
const PAIRED_M = 15;

export const ROAD_CLASSES = Object.keys(CLASSES);

export type Road = {
  id: string;
  n: number; // a small unique number, for fast lookups
  cls: string;
  xs: Float64Array; // Mercator x of each vertex
  ys: Float64Array;
  cum: Float64Array; // metres from the start to each vertex
  length: number; // metres
  perM: number; // Mercator units per metre
  width: number; // carriageway, metres
  drawWidth: number; // carriageway as the map draws it: the whole road even for one half of a dual carriageway
  speed: number; // metres per second: what free traffic does here (UK limit rules, speedLimits.ts)
  limitMph: number; // the legal limit
  dual: boolean; // one carriageway of a dual carriageway
  builtUp: boolean;
  stops?: RoadStop[]; // bus stops on it, by distance along (busStops.ts)
  busRoutes?: RoadRoutes; // London bus routes along it, once known (busRouteMatch.ts)
  density: number; // cars per kilometre per direction, at the busiest hour of the week
  timed?: boolean; // density is measured traffic for the hour shown (trafficRealApply.ts): not scaled by time of day
  oneway: 0 | 1 | -1;
  ring?: boolean; // a roundabout in one piece
  bridge: boolean; // carried on a bridge: the terrain under it is the valley or river, not the deck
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
      if (refs) for (const r of refs) out.push(r);
    }
  return out;
}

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

export function tileRect(t: TileId): Rect {
  const n = 2 ** t.z;
  return { x0: t.x / n, x1: (t.x + 1) / n, y0: t.y / n, y1: (t.y + 1) / n };
}

export const tileKey = (t: TileId) => `${t.z}/${t.x}/${t.y}`;

function spec(f: RoadFeature) {
  if (f.brunnel === "tunnel") return null; // underground: not drawn, so no cars
  if (f.access === "no" || f.access === "private") return null;
  const base = CLASSES[f.cls];
  if (!base) return null;
  if (f.cls === "service" && f.subclass && NOT_THROUGH.has(f.subclass)) return null;
  return f.ramp ? RAMP : base;
}

type Line = { pts: Pt[]; f: RoadFeature; s: { width: number; speed: number; density: number } };

// Tiles are simplified, and a side road's last point often sits on the main road between two of its
// points instead of on one. Left alone, every such junction is a dead end. Each loose road end that lies
// within JOIN_M of another road is moved onto it, adding a point to that road if needed.
function joinLooseEnds(lines: Line[], perM: number) {
  const reach = JOIN_M * perM;
  const onVertex = ON_VERTEX_M * perM;
  // Every vertex, to tell loose ends from joined ones.
  const verts = new Map<number, number[]>(); // node key -> line numbers
  const addVert = (x: number, y: number, li: number) => {
    const k = nodeKey(x, y);
    const list = verts.get(k);
    if (list) list.push(li);
    else verts.set(k, [li]);
  };
  lines.forEach((l, li) => l.pts.forEach(([x, y]) => addVert(x, y, li)));
  const joined = (x: number, y: number, li: number) => {
    const ix = Math.round(x / CELL);
    const iy = Math.round(y / CELL);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const list = verts.get(cellKey(ix + dx, iy + dy));
        if (list?.some((o) => o !== li)) return true;
      }
    return false;
  };
  // Segments in a coarse grid, about 20 m a cell.
  const G = 20 * perM;
  const grid = new Map<number, number[]>(); // packed line*65536+segment
  const gkey = (gx: number, gy: number) => gx * 1048576 + gy;
  lines.forEach((l, li) => {
    for (let i = 0; i + 1 < l.pts.length; i++) {
      const [ax, ay] = l.pts[i];
      const [bx, by] = l.pts[i + 1];
      const gx0 = Math.floor((Math.min(ax, bx) - reach) / G);
      const gx1 = Math.floor((Math.max(ax, bx) + reach) / G);
      const gy0 = Math.floor((Math.min(ay, by) - reach) / G);
      const gy1 = Math.floor((Math.max(ay, by) + reach) / G);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 400) continue; // a very long straight: not worth gridding
      for (let gx = gx0; gx <= gx1; gx++)
        for (let gy = gy0; gy <= gy1; gy++) {
          const k = gkey(gx, gy);
          const list = grid.get(k);
          const v = li * 65536 + i;
          if (list) list.push(v);
          else grid.set(k, [v]);
        }
    }
  });

  const inserts = new Map<number, { seg: number; t: number; p: Pt }[]>();
  const done = new Set<string>(); // loose ends another end has already joined
  lines.forEach((l, li) => {
    for (const end of [0, l.pts.length - 1]) {
      const p = l.pts[end];
      if (done.has(`${li}/${end}`) || joined(p[0], p[1], li)) continue;
      let best: { lj: number; seg: number; t: number; d: number; q: Pt } | null = null;
      for (const v of grid.get(gkey(Math.floor(p[0] / G), Math.floor(p[1] / G))) ?? []) {
        const lj = Math.floor(v / 65536);
        if (lj === li) continue;
        const seg = v % 65536;
        const a = lines[lj].pts[seg];
        const b = lines[lj].pts[seg + 1];
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        if (!l2) continue;
        const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
        const q: Pt = [a[0] + dx * t, a[1] + dy * t];
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d < reach && (!best || d < best.d)) best = { lj, seg, t, d, q };
      }
      if (!best) continue;
      const other = lines[best.lj].pts;
      const segLen = Math.hypot(other[best.seg + 1][0] - other[best.seg][0], other[best.seg + 1][1] - other[best.seg][1]);
      let target: Pt;
      if (best.t * segLen < onVertex || (1 - best.t) * segLen < onVertex) {
        const vi = best.t * segLen < onVertex ? best.seg : best.seg + 1;
        target = other[vi];
        if (vi === 0 || vi === other.length - 1) done.add(`${best.lj}/${vi}`); // two loose ends meet
      } else {
        target = best.q;
        const list = inserts.get(best.lj) ?? [];
        list.push({ seg: best.seg, t: best.t, p: best.q });
        inserts.set(best.lj, list);
      }
      l.pts[end] = [target[0], target[1]];
      addVert(target[0], target[1], li);
    }
  });
  for (const [lj, list] of inserts) {
    // Back to front, so earlier segment numbers stay right.
    list.sort((a, b) => b.seg - a.seg || b.t - a.t);
    for (const ins of list) lines[lj].pts.splice(ins.seg + 1, 0, ins.p);
  }
}

// A junction the tiles split in two leaves two groups of road ends a little apart, each joined to the others
// in its group, so joinLooseEnds does not see them as loose. Cars on one-way roads into such a junction find no
// way on: they pull up and vanish in the middle of the road. Groups made only of road ends (no road passes
// through them) that lie within SPLIT_JUNCTION_M of each other are moved together, to the point between them.
// Ends on the cell's edge stay put: the neighbouring cell's roads meet them there.
function joinSplitJunctions(lines: Line[], perM: number, rect: Rect) {
  const reach = SPLIT_JUNCTION_M * perM;
  const onEdge = (x: number, y: number) =>
    Math.abs(x - rect.x0) < 1e-12 || Math.abs(x - rect.x1) < 1e-12 || Math.abs(y - rect.y0) < 1e-12 || Math.abs(y - rect.y1) < 1e-12;
  const through = new Set<number>(); // node keys some road passes through
  for (const l of lines) for (let i = 1; i + 1 < l.pts.length; i++) through.add(nodeKey(l.pts[i][0], l.pts[i][1]));
  const passesThrough = (x: number, y: number) => {
    const ix = Math.round(x / CELL);
    const iy = Math.round(y / CELL);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (through.has(cellKey(ix + dx, iy + dy))) return true;
    return false;
  };
  type Group = { x: number; y: number; ends: { li: number; end: number }[]; gone: boolean };
  const groups = new Map<number, Group>();
  lines.forEach((l, li) => {
    for (const end of [0, l.pts.length - 1]) {
      const [x, y] = l.pts[end];
      const k = nodeKey(x, y);
      const g = groups.get(k);
      if (g) g.ends.push({ li, end });
      else groups.set(k, { x, y, ends: [{ li, end }], gone: false });
    }
  });
  const loose = [...groups.values()].filter((g) => !onEdge(g.x, g.y) && !passesThrough(g.x, g.y));
  // In a grid of reach-sized squares, so a busy cell is not every pair.
  const grid = new Map<number, Group[]>();
  const gkey = (gx: number, gy: number) => gx * 1048576 + gy;
  for (const g of loose) {
    const k = gkey(Math.floor(g.x / reach), Math.floor(g.y / reach));
    const list = grid.get(k);
    if (list) list.push(g);
    else grid.set(k, [g]);
  }
  for (const a of loose) {
    if (a.gone) continue;
    const gx = Math.floor(a.x / reach);
    const gy = Math.floor(a.y / reach);
    let best: Group | null = null;
    let bestD = reach;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const b of grid.get(gkey(gx + dx, gy + dy)) ?? []) {
          if (b === a || b.gone) continue;
          const d = Math.hypot(b.x - a.x, b.y - a.y);
          if (d < bestD) {
            bestD = d;
            best = b;
          }
        }
    if (!best) continue;
    const mid: Pt = [(a.x + best.x) / 2, (a.y + best.y) / 2];
    for (const { li, end } of [...a.ends, ...best.ends]) lines[li].pts[end] = [mid[0], mid[1]];
    a.gone = true;
    best.gone = true;
  }
}

// Two roads that cross on the flat must meet there: tiles sometimes leave out the shared point, and then
// vehicles on the two drive through each other with no junction to take turns at. Where two lines cross and
// neither is a bridge, both get a point at the crossing.
function joinCrossings(lines: Line[], perM: number) {
  const G = 20 * perM;
  const grid = new Map<number, number[]>(); // packed line*65536+segment
  const gkey = (gx: number, gy: number) => gx * 1048576 + gy;
  const inserts = new Map<number, { seg: number; t: number; p: Pt }[]>();
  const seen = new Set<string>();
  lines.forEach((l, li) => {
    if (l.f.brunnel === "bridge") return;
    for (let i = 0; i + 1 < l.pts.length; i++) {
      const [ax, ay] = l.pts[i];
      const [bx, by] = l.pts[i + 1];
      const gx0 = Math.floor(Math.min(ax, bx) / G);
      const gx1 = Math.floor(Math.max(ax, bx) / G);
      const gy0 = Math.floor(Math.min(ay, by) / G);
      const gy1 = Math.floor(Math.max(ay, by) / G);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 400) continue;
      for (let gx = gx0; gx <= gx1; gx++)
        for (let gy = gy0; gy <= gy1; gy++) {
          const k = gkey(gx, gy);
          const list = grid.get(k) ?? [];
          for (const v of list) {
            const lj = Math.floor(v / 65536);
            const sj = v % 65536;
            if (lj === li || seen.has(`${v}/${li * 65536 + i}`)) continue;
            seen.add(`${v}/${li * 65536 + i}`);
            const [cx, cy] = lines[lj].pts[sj];
            const [dx, dy] = lines[lj].pts[sj + 1];
            const den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
            if (!den) continue;
            const t = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den;
            const u = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / den;
            // Strictly inside both: a crossing at a corner of either is already a shared point or a loose end.
            const eps = 1e-6;
            if (t <= eps || t >= 1 - eps || u <= eps || u >= 1 - eps) continue;
            const p: Pt = [ax + (bx - ax) * t, ay + (by - ay) * t];
            for (const [line, seg, at] of [[li, i, t], [lj, sj, u]] as const) {
              const list2 = inserts.get(line) ?? [];
              list2.push({ seg, t: at, p });
              inserts.set(line, list2);
            }
          }
          list.push(li * 65536 + i);
          grid.set(k, list);
        }
    }
  });
  for (const [li, list] of inserts) {
    list.sort((a, b) => b.seg - a.seg || b.t - a.t);
    for (const ins of list) lines[li].pts.splice(ins.seg + 1, 0, ins.p);
  }
}

// Gives a wide one-way road one lane when the other way's carriageway runs close alongside it (see PAIRED_M):
// with two lanes, its inner one lay across the other carriageway's, and vehicles going opposite ways met
// head on (seen on the Strand, carriageways 7 m apart). Measured from the road's middle.
function narrowPairedCarriageways(roads: Road[]) {
  const mid: [number, number] = [0, 0];
  for (const r of roads) {
    if (r.oneway === 0 || r.width < 11) continue;
    const h = r.length / 2;
    let k = 1;
    while (k < r.cum.length - 1 && r.cum[k] < h) k++;
    const t = (h - r.cum[k - 1]) / (r.cum[k] - r.cum[k - 1] || 1);
    mid[0] = r.xs[k - 1] + (r.xs[k] - r.xs[k - 1]) * t;
    mid[1] = r.ys[k - 1] + (r.ys[k] - r.ys[k - 1]) * t;
    const fx = (r.xs[k] - r.xs[k - 1]) * r.oneway;
    const fy = (r.ys[k] - r.ys[k - 1]) * r.oneway;
    const reach = PAIRED_M * r.perM;
    let nearest = Infinity;
    for (const o of roads) {
      if (o === r || o.oneway === 0) continue;
      const [x0, y0, x1, y1] = o.box;
      if (mid[0] < x0 - reach || mid[0] > x1 + reach || mid[1] < y0 - reach || mid[1] > y1 + reach) continue;
      for (let i = 0; i + 1 < o.xs.length; i++) {
        const dx = o.xs[i + 1] - o.xs[i];
        const dy = o.ys[i + 1] - o.ys[i];
        const l2 = dx * dx + dy * dy;
        if (!l2) continue;
        // The other way: its direction of travel against this one's.
        if ((dx * fx + dy * fy) * o.oneway >= -0.7 * Math.sqrt(l2 * (fx * fx + fy * fy))) continue;
        const u = Math.min(1, Math.max(0, ((mid[0] - o.xs[i]) * dx + (mid[1] - o.ys[i]) * dy) / l2));
        const d = Math.hypot(o.xs[i] + dx * u - mid[0], o.ys[i] + dy * u - mid[1]) / r.perM;
        if (d < nearest) nearest = d;
      }
    }
    if (nearest <= PAIRED_M) r.width = Math.min(r.width, 10.9);
  }
}

// The limit and speed of a road: from its class and where it is (a built-up area is judged at both ends and the
// middle, two of the three deciding).
function limitOf(f: RoadFeature, xs: Float64Array, ys: Float64Array, built?: BuiltUpMap) {
  const n = xs.length - 1;
  const mid = Math.floor(n / 2);
  let votes = 0;
  if (built) for (const i of [0, mid, n]) if (built.isBuiltUp(xs[i], ys[i])) votes++;
  return roadLimit({
    cls: f.cls,
    ramp: !!f.ramp,
    oneway: f.oneway !== 0,
    expressway: f.expressway,
    builtUp: votes >= 2,
    lon: lonOf(xs[mid]),
    lat: latOf(ys[mid]),
    maxspeed: f.maxspeed,
  });
}

// The tiles leave many roundabouts two-way (theirs is implied by a tag they do not carry), and vehicles going both
// ways round a ring lock solid. A road in one piece that closes on itself in something near a circle is one, and goes
// clockwise, as in Britain: 1 if that is the way its points run, -1 if against them, 0 if it is no roundabout.
const RING_MAX_M = 500;
const RING_ROUNDNESS = 0.7; // 4π × area / length²: 1 for a circle, 0.79 for a square
function roundabout(xs: Float64Array, ys: Float64Array, length: number, perM: number): 1 | -1 | 0 {
  const n = xs.length - 1;
  if (n < 6 || length > RING_MAX_M || nodeKey(xs[0], ys[0]) !== nodeKey(xs[n], ys[n])) return 0;
  let twice = 0;
  for (let i = 0; i < n; i++) twice += (xs[i] - xs[0]) * (ys[i + 1] - ys[0]) - (xs[i + 1] - xs[0]) * (ys[i] - ys[0]);
  const area = twice / 2 / (perM * perM);
  if ((4 * Math.PI * Math.abs(area)) / length ** 2 < RING_ROUNDNESS) return 0;
  return area > 0 ? 1 : -1; // y runs south, so a positive area is clockwise on the map
}

let nextRoadN = 1;

// A road's id: its cell, its two ends and its length. The same road gets the same id when its cell is built
// again from more tiles (cells near the edge of the loaded map are built in part first), so the vehicles on it
// carry on along the new copy.
function roadId(cell: string, xs: Float64Array, ys: Float64Array, length: number, seen: Map<string, number>): string {
  const n = xs.length - 1;
  const base = `${cell}/${nodeKey(xs[0], ys[0])}/${nodeKey(xs[n], ys[n])}/${Math.round(length * 10)}`;
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count ? `${base}#${count}` : base;
}

// The roads of one tile (a "cell"): clipped to it, junctions repaired. Built once per cell and kept. The
// features may come from the cell's own map tile, from a bigger tile it lies in, or from several smaller ones
// that make it up: each feature is clipped to its own tile as well, since tiles carry a margin beyond their edge.
// What else the tiles know about the area, for the speed limits (built-up or not) and the bus stops.
export type AreaInfo = { builtUp?: BuiltUpMap; stops?: BusStopIndex };

export function buildTileRoads(tile: TileId, features: RoadFeature[], area?: AreaInfo): Road[] {
  const rect = tileRect(tile);
  const key = tileKey(tile);
  const lines: Line[] = [];
  for (const f of features) {
    const s = spec(f);
    const raw = f.xy ?? f.coords.map(([lon, lat]): Pt => [mercX(lon), mercY(lat)]);
    if (!s || raw.length < 2) continue;
    const own = tileRect(f.tile);
    const clip = {
      x0: Math.max(rect.x0, own.x0),
      x1: Math.min(rect.x1, own.x1),
      y0: Math.max(rect.y0, own.y0),
      y1: Math.min(rect.y1, own.y1),
    };
    if (clip.x0 >= clip.x1 || clip.y0 >= clip.y1) continue;
    for (const pts of clipToRect(raw, clip)) lines.push({ pts, f, s });
  }
  const perM = unitsPerMetre((rect.y0 + rect.y1) / 2);
  joinLooseEnds(lines, perM);
  joinSplitJunctions(lines, perM, rect);
  joinCrossings(lines, perM);

  const roads: Road[] = [];
  const ids = new Map<string, number>();
  lines.forEach(({ pts, f, s }) => {
    // Drop repeated points (a join can land on a neighbour).
    const clean: Pt[] = [];
    for (const p of pts) {
      const last = clean[clean.length - 1];
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-12) clean.push(p);
    }
    if (clean.length < 2) return;
    const xs = new Float64Array(clean.length);
    const ys = new Float64Array(clean.length);
    const cum = new Float64Array(clean.length);
    for (let i = 0; i < clean.length; i++) {
      xs[i] = clean[i][0];
      ys[i] = clean[i][1];
      if (i) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]) / perM;
    }
    const length = cum[clean.length - 1];
    if (length < MIN_PIECE_M) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] < x0) x0 = xs[i];
      if (xs[i] > x1) x1 = xs[i];
      if (ys[i] < y0) y0 = ys[i];
      if (ys[i] > y1) y1 = ys[i];
    }
    const rule = limitOf(f, xs, ys, area?.builtUp);
    const ring = roundabout(xs, ys, length, perM);
    roads.push({
      id: roadId(key, xs, ys, length, ids),
      n: nextRoadN++,
      cls: f.cls,
      xs,
      ys,
      cum,
      length,
      perM,
      width: s.width,
      drawWidth: f.oneway && !f.ramp ? (ONEWAY_DRAW_WIDTH[f.cls] ?? s.width) : s.width,
      speed: rule.speed,
      limitMph: rule.limitMph,
      dual: rule.dual,
      builtUp: rule.builtUp,
      density: s.density,
      oneway: f.oneway === 1 ? 1 : f.oneway === -1 ? -1 : ring,
      ring: ring !== 0,
      bridge: f.brunnel === "bridge",
      box: [x0, y0, x1, y1],
    });
  });
  narrowPairedCarriageways(roads);
  if (area?.stops) {
    const reach = 20 * perM; // a stop just over the cell's edge may be on a road in it
    bindStops(roads, area.stops.inRect({ x0: rect.x0 - reach, y0: rect.y0 - reach, x1: rect.x1 + reach, y1: rect.y1 + reach }));
  }
  return roads;
}

// The network over a set of tiles' roads. Cheap: only the junction index is rebuilt.
export function joinTiles(tiles: Road[][]): Network {
  const roads: Road[] = [];
  const byId = new Map<string, Road>();
  const nodes = new Map<number, NodeRef[]>();
  for (const list of tiles)
    for (const road of list) {
      roads.push(road);
      byId.set(road.id, road);
      for (let i = 0; i < road.xs.length; i++) {
        const key = nodeKey(road.xs[i], road.ys[i]);
        const refs = nodes.get(key);
        if (refs) refs.push({ road, i });
        else nodes.set(key, [{ road, i }]);
      }
    }
  return { roads, byId, nodes };
}

// All in one go, grouping the lines by the tile they came from (tests, and anything without a tile cache).
export function buildNetwork(features: RoadFeature[]): Network {
  const byTile = new Map<string, { tile: TileId; list: RoadFeature[] }>();
  for (const f of features) {
    const k = tileKey(f.tile);
    const entry = byTile.get(k);
    if (entry) entry.list.push(f);
    else byTile.set(k, { tile: f.tile, list: [f] });
  }
  return joinTiles([...byTile.values()].map(({ tile, list }) => buildTileRoads(tile, list)));
}

export const emptyNetwork = (): Network => ({ roads: [], byId: new Map(), nodes: new Map() });
