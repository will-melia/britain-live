// The road network the simulated cars drive on, built from the OpenFreeMap road lines the map already
// loads. Pure code: no map, no browser. Cars are an illustration, not a data feed.
//
// Roads are built one map tile at a time and kept: a tile's roads never change, so the network for the view
// is just the cached tiles around it joined together. Nothing is rebuilt while the map pans or tiles load.

export type LonLat = [number, number];
export type TileId = { z: number; x: number; y: number };
type Pt = [number, number];

// One road line as the vector tile carries it.
export type RoadFeature = {
  cls: string;
  subclass?: string;
  access?: string;
  brunnel?: string;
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
// A road that ends this close to the side of another one meets it there: tiles often drop the shared point.
const JOIN_M = 1.5;
// When that meeting point is this close to an existing corner of the other road, use the corner.
const ON_VERTEX_M = 0.5;
// Tiles also split some junctions in two: the roads coming in end at one point and the roads going on start
// a metre or two away (seen at Trafalgar Square, 1.1 to 1.9 m). Road ends this close together are one junction.
const SPLIT_JUNCTION_M = 2.5;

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

let nextRoadN = 1;

// The roads of one tile (a "cell"): clipped to it, junctions repaired. Built once per cell and kept. The
// features may come from the cell's own map tile, from a bigger tile it lies in, or from several smaller ones
// that make it up: each feature is clipped to its own tile as well, since tiles carry a margin beyond their edge.
export function buildTileRoads(tile: TileId, features: RoadFeature[]): Road[] {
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

  const roads: Road[] = [];
  lines.forEach(({ pts, f, s }, k) => {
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
    roads.push({
      id: `${key}/${k}`,
      n: nextRoadN++,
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
      box: [x0, y0, x1, y1],
    });
  });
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
