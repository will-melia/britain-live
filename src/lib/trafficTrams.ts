// Simulated trams, running along the real tram lines in the map tiles the app already loads. No feed behind
// them: the tiles' transportation layer carries tram and light rail lines (class "transit", subclass "tram" or
// "light_rail"), and these trams are an illustration that runs on them, not live positions. Pure code.
//
// A tram line is only a line of track: trams on it go to the end, carry on along whichever line continues
// from there (straightest, and the way of the left-hand running that the neighbouring track shows), and at
// a terminus wait a while and go back. Trams that follow each other keep a gap. Each tram is three sections
// that follow the line one behind another, so it bends round corners as a real one does.
// Where a tram line shares a street: cars stop short of a tram and of the track it is about to cover (gapFor, which
// trafficSim.ts asks), and a tram stops behind a car that is on its track ahead. So that the two can never wait on
// each other for ever, a tram that has been held by cars for TRAM_PATIENCE_S goes on regardless. Not through a car
// facing it head-on, though: that one cannot get by, so it is told to clear off (Car.inTheWay) and the tram waits.

import { clipToRect, lonOf, latOf, mercX, mercY, tileKey, tileRect, unitsPerMetre, type RoadFeature, type TileId } from "./trafficNetwork.ts";
import { pathPose, pointAt as pointOnRoad, VEHICLES, type Car, type Pose, type Region, type Rng, type SpawnCheck } from "./trafficSim.ts";

// The tram and light rail systems, as a box of longitude and latitude (west, south, east, north) round each. A
// feature of subclass "tram" is a tram line wherever it is. "light_rail" is also used for what is not a tram
// (the Docklands Light Railway, the Tyne and Wear Metro), so it counts only inside a system that is tagged that
// way, which is Manchester's Metrolink.
export type TramSystem = { name: string; colour: number; box: [number, number, number, number]; lightRail?: boolean };
export const TRAM_SYSTEMS: readonly TramSystem[] = [
  { name: "Manchester Metrolink", colour: 0xf0b323, box: [-2.75, 53.33, -1.95, 53.67], lightRail: true },
  { name: "Edinburgh Trams", colour: 0xa4202f, box: [-3.5, 55.88, -3.05, 56.0] },
  { name: "Sheffield Supertram", colour: 0x2a6bb5, box: [-1.7, 53.25, -1.25, 53.5] },
  { name: "Nottingham Express Transit", colour: 0x2f8f56, box: [-1.4, 52.85, -1.05, 53.08] },
  { name: "West Midlands Metro", colour: 0x2f7bd0, box: [-2.2, 52.4, -1.85, 52.7] },
  { name: "Tramlink", colour: 0x3a9d45, box: [-0.35, 51.33, 0.0, 51.42] },
  { name: "Blackpool Tramway", colour: 0xb02a72, box: [-3.1, 53.7, -2.95, 53.95] },
];
export const OTHER_TRAM_COLOUR = 0x8a98a8;

export function tramSystemAt(lon: number, lat: number): TramSystem | null {
  for (const s of TRAM_SYSTEMS) if (lon >= s.box[0] && lon <= s.box[2] && lat >= s.box[1] && lat <= s.box[3]) return s;
  return null;
}

// Parts of tram track that are not the main line: no tram runs there.
const SIDE_TRACK = new Set(["siding", "yard", "crossover", "spur"]);

// Is this tile feature a tram line a tram can run on? On the surface (tunnels are not drawn, bridges would need
// their deck height), a main track, of subclass tram, or light_rail inside a system that uses it.
export function isTramFeature(f: RoadFeature): boolean {
  if (f.cls !== "transit") return false;
  if (f.brunnel === "tunnel" || f.brunnel === "bridge") return false;
  if (f.service && SIDE_TRACK.has(f.service)) return false;
  if (f.subclass === "tram") return true;
  if (f.subclass !== "light_rail") return false;
  const p = f.xy?.[0];
  const [lon, lat] = p ? [lonOf(p[0]), latOf(p[1])] : (f.coords[0] ?? [NaN, NaN]);
  return tramSystemAt(lon, lat)?.lightRail === true;
}

export type TramLine = {
  id: string;
  n: number;
  xs: Float64Array;
  ys: Float64Array;
  cum: Float64Array; // metres from the start to each vertex
  length: number;
  perM: number;
  box: [number, number, number, number];
  colour: number; // the livery of the system it is in
};

let nextLineN = 1;
const MIN_LINE_M = 4;

// The tram lines of one cell, clipped to it, from the features of the map tiles that cover it (as the road
// cells in trafficNetwork.ts are built). Anything that is not a tram line is ignored.
export function buildTileTramLines(tile: TileId, features: RoadFeature[]): TramLine[] {
  const rect = tileRect(tile);
  const cell = tileKey(tile);
  const perM = unitsPerMetre((rect.y0 + rect.y1) / 2);
  const out: TramLine[] = [];
  const seen = new Map<string, number>();
  for (const f of features) {
    if (!isTramFeature(f)) continue;
    const raw = f.xy ?? f.coords.map(([lon, lat]): [number, number] => [mercX(lon), mercY(lat)]);
    if (raw.length < 2) continue;
    const own = tileRect(f.tile);
    const clip = {
      x0: Math.max(rect.x0, own.x0),
      x1: Math.min(rect.x1, own.x1),
      y0: Math.max(rect.y0, own.y0),
      y1: Math.min(rect.y1, own.y1),
    };
    if (clip.x0 >= clip.x1 || clip.y0 >= clip.y1) continue;
    for (const pts of clipToRect(raw, clip)) {
      const clean: [number, number][] = [];
      for (const p of pts) {
        const last = clean[clean.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-12) clean.push(p);
      }
      if (clean.length < 2) continue;
      const xs = new Float64Array(clean.length);
      const ys = new Float64Array(clean.length);
      const cum = new Float64Array(clean.length);
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (let i = 0; i < clean.length; i++) {
        xs[i] = clean[i][0];
        ys[i] = clean[i][1];
        if (i) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]) / perM;
        x0 = Math.min(x0, xs[i]);
        x1 = Math.max(x1, xs[i]);
        y0 = Math.min(y0, ys[i]);
        y1 = Math.max(y1, ys[i]);
      }
      const length = cum[clean.length - 1];
      if (length < MIN_LINE_M) continue;
      const base = `tram/${cell}/${Math.round(xs[0] / perM)}/${Math.round(ys[0] / perM)}/${Math.round(length * 10)}`;
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      const sys = tramSystemAt(lonOf(xs[0]), latOf(ys[0]));
      out.push({
        id: count ? `${base}#${count}` : base,
        n: nextLineN++,
        xs,
        ys,
        cum,
        length,
        perM,
        box: [x0, y0, x1, y1],
        colour: sys?.colour ?? OTHER_TRAM_COLOUR,
      });
    }
  }
  return out;
}

// Where along the line, as Mercator x and y.
export function pointOnLine(line: TramLine, s: number, out: [number, number]) {
  const { cum, xs, ys } = line;
  const n = cum.length;
  if (s <= 0) {
    out[0] = xs[0];
    out[1] = ys[0];
    return out;
  }
  if (s >= cum[n - 1]) {
    out[0] = xs[n - 1];
    out[1] = ys[n - 1];
    return out;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1);
  out[0] = xs[lo] + (xs[hi] - xs[lo]) * t;
  out[1] = ys[lo] + (ys[hi] - ys[lo]) * t;
  return out;
}

// Tram lines this close together at their ends are joined (tiles do not always share the exact point).
const JOIN_M = 3;
// A parallel track this far off to one side is the other way's, and says which way a tram on this one runs.
const PAIR_MIN_M = 1;
const PAIR_MAX_M = 8;

export type LineEnd = { line: TramLine; end: 0 | 1 };
export type TramNetwork = {
  lines: TramLine[];
  byId: Map<string, TramLine>;
  ends: Map<number, LineEnd[]>;
  cell: number; // metres JOIN_M in Mercator units
  // 1: trams on this line run towards its end, -1: towards its start, 0: either (no neighbouring track to tell by).
  // Trams drive on the left, so the other way's track is on their right.
  pref: Map<number, 0 | 1 | -1>;
};

const endKey = (ix: number, iy: number) => ix * 16777216 + iy;

export const emptyTramNetwork = (): TramNetwork => ({ lines: [], byId: new Map(), ends: new Map(), cell: 1, pref: new Map() });

export function joinTramLines(cells: TramLine[][]): TramNetwork {
  const net = emptyTramNetwork();
  for (const list of cells) for (const line of list) {
    net.lines.push(line);
    net.byId.set(line.id, line);
  }
  if (!net.lines.length) return net;
  net.cell = JOIN_M * net.lines[0].perM;
  for (const line of net.lines) {
    for (const end of [0, 1] as const) {
      const i = end ? line.xs.length - 1 : 0;
      const k = endKey(Math.floor(line.xs[i] / net.cell), Math.floor(line.ys[i] / net.cell));
      const list = net.ends.get(k);
      if (list) list.push({ line, end });
      else net.ends.set(k, [{ line, end }]);
    }
    net.pref.set(line.n, 0);
  }
  // Which way each line runs: by the nearest parallel track alongside its middle.
  const mid: [number, number] = [0, 0];
  const reach = PAIR_MAX_M * net.lines[0].perM;
  for (const line of net.lines) {
    if (line.length < 12) continue;
    pointOnLine(line, line.length / 2, mid);
    const a = pointOnLine(line, line.length / 2 - 3, [0, 0]);
    const b = pointOnLine(line, line.length / 2 + 3, [0, 0]);
    let fx = b[0] - a[0];
    let fy = b[1] - a[1];
    const fl = Math.hypot(fx, fy) || 1;
    fx /= fl;
    fy /= fl;
    let best = Infinity;
    let left = 0;
    for (const o of net.lines) {
      if (o === line) continue;
      const [x0, y0, x1, y1] = o.box;
      if (mid[0] < x0 - reach || mid[0] > x1 + reach || mid[1] < y0 - reach || mid[1] > y1 + reach) continue;
      for (let i = 0; i + 1 < o.xs.length; i++) {
        const dx = o.xs[i + 1] - o.xs[i];
        const dy = o.ys[i + 1] - o.ys[i];
        const l2 = dx * dx + dy * dy;
        if (!l2) continue;
        if (Math.abs(dx * fx + dy * fy) < 0.85 * Math.sqrt(l2)) continue; // not alongside
        const u = Math.min(1, Math.max(0, ((mid[0] - o.xs[i]) * dx + (mid[1] - o.ys[i]) * dy) / l2));
        const px = o.xs[i] + dx * u - mid[0];
        const py = o.ys[i] + dy * u - mid[1];
        const d = Math.hypot(px, py) / line.perM;
        if (d < PAIR_MIN_M || d > PAIR_MAX_M || d >= best) continue;
        best = d;
        left = px * fy - py * fx; // + : the other track is to the left of this one's forward direction
      }
    }
    if (best < Infinity) net.pref.set(line.n, left > 0 ? -1 : 1);
  }
  return net;
}

// ---------------------------------------------------------------------------------------------------------------
// The trams

export const MAX_TRAMS = 10;
export const TRAM_SECTIONS = 3;
export const SECTION_M = 9.6; // each section's length
export const SECTION_GAP_M = 0.5; // the articulation between them
export const TRAM_LENGTH_M = TRAM_SECTIONS * SECTION_M + (TRAM_SECTIONS - 1) * SECTION_GAP_M;
export const TRAM_WIDTH_M = 2.65;
export const TRAM_HEIGHT_M = 3.5;
const TRAMS_PER_KM = 0.9; // per km of line (each track counted on its own)
const TRAM_SPEED = 10.5; // m/s, about 38 km/h
const TRAM_ACCEL = 1.0;
const TRAM_DECEL = 1.1;
const TRAM_HARD = 2.8;
const TRAM_HEADWAY = 1.6;
const TRAM_MIN_GAP = 6;
const TERMINUS_WAIT_S: [number, number] = [8, 16];
const LOOK_M = 3;
const SPAWN_APART_M = 90; // not nearer than this to another tram on the same line
const REATTACH_M = 2; // a tram follows its track onto a re-cut line this close
const TRAM_PATIENCE_S = 15; // held by cars this long, a tram goes through them
const HEAD_ON_WAIT_S = 3; // a car standing nose to nose with a tram this long turns back or leaves
const YIELD_AHEAD_S = 4; // cars keep off the track a moving tram covers in this long
const TRACK_STEP_M = 1.5; // how finely the track and a car's path are compared
const CLEAR_M = 0.3; // room left between a car's side and a tram's

export type TramNext = { line: TramLine; i: number; dir: 1 | -1 };
type TramPrev = { line: TramLine; s: number; dir: 1 | -1; entry: number };

export type Tram = {
  id: number;
  line: TramLine;
  s: number; // metres along the line to the middle of the tram
  dir: 1 | -1;
  v: number;
  speedFactor: number;
  next?: TramNext | null; // the line it goes on to at the end of this one; null: a terminus; undefined: not chosen yet
  prev?: TramPrev;
  dwell: number; // seconds left waiting at a terminus
  colour: number;
  hs: number[]; // ground height under each section it is drawn at, kept by the layer (NaN: not known yet)
  gs: number[]; // and at the layer's last lookup
  held?: number; // seconds it has stood for cars on its track
  zone?: number[]; // x, y pairs along the track it covers now and in the next few seconds, for the cars
  body?: number; // how many numbers at the start of zone are under the tram itself
  zoneBox?: [number, number, number, number]; // x0, y0, x1, y1 of zone
};

export type TramPose = { x: number; y: number; fx: number; fy: number };

const P: [number, number] = [0, 0];
const Q: [number, number] = [0, 0];
const AT: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };

// The point d metres ahead of the tram's middle along its way (behind if d < 0): on to the next line past the end
// of this one, and back along the line it came from before the start.
function along(t: Tram, d: number, out: [number, number]) {
  const { line, dir } = t;
  const u = t.s + dir * d;
  if (d > 0 && (u > line.length || u < 0) && t.next) {
    const beyond = u > line.length ? u - line.length : -u;
    return pointOnLine(t.next.line, t.next.line.cum[t.next.i] + t.next.dir * beyond, out);
  }
  if (d < 0 && t.prev) {
    const since = (t.s - t.prev.entry) * dir;
    if (since < -d) return pointOnLine(t.prev.line, t.prev.s - t.prev.dir * (-d - Math.max(0, since)), out);
  }
  return pointOnLine(line, u, out);
}

// The place and heading of section k (0 = the front) of the tram, in Mercator space.
export function sectionPose(t: Tram, k: number, out: TramPose): TramPose {
  const d = ((TRAM_SECTIONS - 1) / 2 - k) * (SECTION_M + SECTION_GAP_M);
  along(t, d - LOOK_M, P);
  along(t, d + LOOK_M, Q);
  let fx = Q[0] - P[0];
  let fy = Q[1] - P[1];
  const l = Math.hypot(fx, fy);
  if (l > 0) {
    fx /= l;
    fy /= l;
  } else {
    fx = 1;
    fy = 0;
  }
  along(t, d, P);
  out.x = P[0];
  out.y = P[1];
  out.fx = fx;
  out.fy = fy;
  return out;
}

// Fastest a tram may go this far before a bend, braking comfortably.
function bendSpeed(dot: number, distM: number): number {
  if (dot > 0.97) return Infinity;
  const bend = 3 + 8 * Math.max(0, dot) ** 2;
  return Math.sqrt(bend * bend + 2 * TRAM_DECEL * Math.max(0, distM));
}

export class Trams {
  trams: Tram[] = [];
  net: TramNetwork = emptyTramNetwork();
  private nextId = 1;
  private rng: Rng;
  private filled = false;

  constructor(rng: Rng = Math.random) {
    this.rng = rng;
  }

  setNetwork(net: TramNetwork, region?: Region, canSpawn?: SpawnCheck) {
    this.net = net;
    const inNet = (l: TramLine) => {
      const n = net.byId.get(l.id);
      return n && Math.abs(n.length - l.length) < 0.05 ? n : null;
    };
    this.trams = this.trams.filter((t) => {
      const line = inNet(t.line);
      if (!line) return this.reattach(t);
      t.line = line;
      const nx = t.next ? inNet(t.next.line) : null;
      t.next = nx ? { ...t.next!, line: nx } : undefined; // chosen again
      if (t.prev) {
        const pl = inNet(t.prev.line);
        t.prev = pl ? { ...t.prev, line: pl } : undefined;
      }
      t.colour = line.colour;
      return true;
    });
    if (region) this.maintain(region, canSpawn);
  }

  // A tram whose line is gone: a cell built again from finer map tiles cuts the same track into other pieces.
  // Puts it on the line now under it, running the same way. False if there is no track there any more.
  private reattach(t: Tram): boolean {
    const perM = t.line.perM;
    pointOnLine(t.line, t.s, P);
    pointOnLine(t.line, t.s - t.dir * LOOK_M, Q);
    let hx = P[0] - Q[0];
    let hy = P[1] - Q[1];
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    let best = REATTACH_M;
    let found: { line: TramLine; s: number; dir: 1 | -1 } | null = null;
    for (const l of this.net.lines) {
      for (let i = 0; i + 1 < l.xs.length; i++) {
        const dx = l.xs[i + 1] - l.xs[i];
        const dy = l.ys[i + 1] - l.ys[i];
        const len = Math.hypot(dx, dy);
        if (!len) continue;
        const dot = (dx * hx + dy * hy) / len;
        if (Math.abs(dot) < 0.8) continue;
        const u = Math.min(1, Math.max(0, ((P[0] - l.xs[i]) * dx + (P[1] - l.ys[i]) * dy) / (len * len)));
        const d = Math.hypot(l.xs[i] + dx * u - P[0], l.ys[i] + dy * u - P[1]) / perM;
        if (d >= best) continue;
        best = d;
        found = { line: l, s: l.cum[i] + (l.cum[i + 1] - l.cum[i]) * u, dir: dot > 0 ? 1 : -1 };
      }
    }
    if (!found) return false;
    t.line = found.line;
    t.s = found.s;
    t.dir = found.dir;
    t.colour = found.line.colour;
    t.next = undefined;
    // The line behind it, so the rear sections follow the track back and do not bunch up at this piece's start.
    const back = this.choose({ ...t, dir: (t.dir * -1) as 1 | -1 });
    t.prev = back
      ? { line: back.line, s: back.line.cum[back.i], dir: (back.dir * -1) as 1 | -1, entry: t.dir === 1 ? 0 : t.line.length }
      : undefined;
    return true;
  }

  clear() {
    this.trams.length = 0;
    this.filled = false;
  }

  maintain(region: Region, canSpawn?: SpawnCheck) {
    const far = region.radiusM * 1.6;
    this.trams = this.trams.filter((t) => this.distanceM(t.line, t.s, region) <= far);
    const lines: TramLine[] = [];
    const weights: number[] = [];
    let total = 0;
    for (const l of this.net.lines) {
      if (l.length < TRAM_LENGTH_M + 8) continue;
      const [x0, y0, x1, y1] = l.box;
      const dx = Math.max(x0 - region.x, 0, region.x - x1);
      const dy = Math.max(y0 - region.y, 0, region.y - y1);
      if (Math.hypot(dx, dy) / l.perM > region.radiusM) continue;
      total += l.length;
      lines.push(l);
      weights.push(total);
    }
    const target = Math.min(MAX_TRAMS, Math.ceil((total / 1000) * TRAMS_PER_KM)); // a short stretch still gets one
    if (this.trams.length < target * 0.5) this.filled = false;
    const check = this.filled ? canSpawn : undefined;
    let want = target - this.trams.length;
    for (let tries = 0; want > 0 && tries < want * 6 + 20; tries++) {
      const pick = this.rng() * total;
      let lo = 0;
      let hi = weights.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (weights[mid] < pick) lo = mid + 1;
        else hi = mid;
      }
      if (this.spawn(lines[lo], check)) want--;
    }
    if (target > 0 && this.trams.length >= target * 0.9) this.filled = true;
  }

  private distanceM(line: TramLine, s: number, region: Region) {
    const p = pointOnLine(line, s, [0, 0]);
    return Math.hypot(p[0] - region.x, p[1] - region.y) / line.perM;
  }

  private spawn(line: TramLine, canSpawn?: SpawnCheck): Tram | null {
    const margin = TRAM_LENGTH_M / 2 + 2;
    if (line.length < 2 * margin) return null;
    const pref = this.net.pref.get(line.n) ?? 0;
    const dir: 1 | -1 = pref !== 0 ? pref : this.rng() < 0.5 ? 1 : -1;
    const s = margin + this.rng() * (line.length - 2 * margin);
    if (canSpawn) {
      const p = pointOnLine(line, s, [0, 0]);
      if (!canSpawn(p[0], p[1])) return null;
    }
    for (const o of this.trams) if (o.line === line && Math.abs(o.s - s) < SPAWN_APART_M) return null;
    const speedFactor = 0.9 + this.rng() * 0.15;
    const t: Tram = {
      id: this.nextId++,
      line,
      s,
      dir,
      v: TRAM_SPEED * speedFactor * 0.6,
      speedFactor,
      dwell: 0,
      colour: line.colour,
      hs: [NaN, NaN, NaN],
      gs: [NaN, NaN, NaN],
    };
    this.trams.push(t);
    return t;
  }

  // The line a tram goes on to at the end it is heading for: one that starts (or ends) there, not turning back on
  // itself, preferring the straightest and the one that runs the way trams here do. Null at a terminus.
  private choose(t: Tram): TramNext | null {
    const { line, dir } = t;
    const iEnd = dir === 1 ? line.xs.length - 1 : 0;
    const ex = line.xs[iEnd];
    const ey = line.ys[iEnd];
    const ip = iEnd - dir;
    let hx = ex - line.xs[ip];
    let hy = ey - line.ys[ip];
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    const net = this.net;
    const cx = Math.floor(ex / net.cell);
    const cy = Math.floor(ey / net.cell);
    let sum = 0;
    let found: { next: TramNext; w: number }[] | null = null;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const e of net.ends.get(endKey(cx + dx, cy + dy)) ?? []) {
          if (e.line === line) continue;
          const j = e.end ? e.line.xs.length - 1 : 0;
          if (Math.hypot(e.line.xs[j] - ex, e.line.ys[j] - ey) / line.perM > JOIN_M) continue;
          const d: 1 | -1 = e.end ? -1 : 1;
          const k = j + d;
          let ox = e.line.xs[k] - e.line.xs[j];
          let oy = e.line.ys[k] - e.line.ys[j];
          const ol = Math.hypot(ox, oy) || 1;
          ox /= ol;
          oy /= ol;
          const dot = hx * ox + hy * oy;
          if (dot < 0.3) continue; // trams cannot turn back on themselves, or take a hairpin
          const pref = net.pref.get(e.line.n) ?? 0;
          const w = (dot + 0.1) ** 2 * (pref === 0 || pref === d ? 1 : 0.02);
          sum += w;
          (found ??= []).push({ next: { line: e.line, i: j, dir: d }, w: sum });
        }
    if (!found) return null;
    const pick = this.rng() * sum;
    for (const f of found) if (pick <= f.w) return f.next;
    return found[found.length - 1].next;
  }

  // How far the car's front may go before it would be in a tram's way, as a gap to a standing obstacle; Infinity if
  // nothing is in the way. A car already on the track a tram is coming along drives clear; one with the tram itself
  // in front of it stops, whatever it is standing on.
  gapFor(car: Car): number {
    if (!this.trams.length) return Infinity;
    const perM = car.road.perM;
    const half = car.len / 2;
    const reach = half + (car.v * car.v) / 4 + 12;
    const clear = ((TRAM_WIDTH_M + VEHICLES[car.kind].width) / 2 + CLEAR_M) * perM;
    // Only trams whose track comes within the car's reach: nearly every car has none, and stops here.
    let near: Tram[] | null = null;
    let placed = false;
    const far = reach * perM + clear;
    for (const t of this.trams) {
      const box = t.zoneBox;
      if (!box) continue;
      if (!placed) {
        pointOnRoad(car.road, car.s, P);
        placed = true;
      }
      if (P[0] < box[0] - far || P[0] > box[2] + far || P[1] < box[1] - far || P[1] > box[3] + far) continue;
      (near ??= []).push(t);
    }
    if (!near) return Infinity;
    // Is this point on the tram itself (body), or on the track about to be covered?
    const touches = (t: Tram, x: number, y: number, body: boolean) => {
      const box = t.zoneBox!;
      if (x < box[0] - clear || x > box[2] + clear || y < box[1] - clear || y > box[3] + clear) return false;
      const z = t.zone!;
      for (let i = body ? 0 : t.body!, end = body ? t.body! : z.length; i < end; i += 2) {
        const dx = z[i] - x;
        const dy = z[i + 1] - y;
        if (dx * dx + dy * dy < clear * clear) return true;
      }
      return false;
    };
    pathPose(car, 0, AT);
    const midX = AT.x;
    const midY = AT.y;
    pathPose(car, half, AT);
    const inside = near.map((t) => touches(t, midX, midY, true)); // already into it: get out
    const onTrack = near.map((t) => touches(t, midX, midY, false) || touches(t, AT.x, AT.y, false));
    for (let d = TRACK_STEP_M; d <= reach; d += TRACK_STEP_M) {
      pathPose(car, d, AT);
      for (let k = 0; k < near.length; k++)
        if ((!inside[k] && touches(near[k], AT.x, AT.y, true)) || (!onTrack[k] && d > half && touches(near[k], AT.x, AT.y, false)))
          return Math.max(0.2, d - half);
    }
    return Infinity;
  }

  private setZone(t: Tram) {
    const zone = (t.zone ??= []);
    zone.length = 0;
    const front = TRAM_LENGTH_M / 2;
    const ahead = front + (t.dwell > 0 || t.v < 0.5 ? 0 : t.v * YIELD_AHEAD_S);
    for (let d = -front; d <= ahead; d += TRACK_STEP_M) {
      along(t, d, P);
      zone.push(P[0], P[1]);
      if (d <= front) t.body = zone.length;
    }
    const box = (t.zoneBox ??= [0, 0, 0, 0]);
    box[0] = box[2] = zone[0];
    box[1] = box[3] = zone[1];
    for (let i = 2; i < zone.length; i += 2) {
      box[0] = Math.min(box[0], zone[i]);
      box[1] = Math.min(box[1], zone[i + 1]);
      box[2] = Math.max(box[2], zone[i]);
      box[3] = Math.max(box[3], zone[i + 1]);
    }
  }

  // The nearest car on the tram's track ahead of it, how far ahead of its front, and whether it faces the tram; or
  // null. A car on the track anywhere the tram would reach while braking counts.
  private carAhead(t: Tram, cars: readonly Car[]): { d: number; car: Car; headOn: boolean } | null {
    const perM = t.line.perM;
    const front = TRAM_LENGTH_M / 2;
    const reach = front + (t.v * t.v) / (2 * TRAM_DECEL) + TRAM_MIN_GAP + 4;
    along(t, 0, P);
    const x = P[0];
    const y = P[1];
    const far = (reach + 20) * perM;
    let near: { car: Car; x: number; y: number; fx: number; fy: number; hl: number; hw: number }[] | null = null;
    for (const car of cars) {
      const [x0, y0, x1, y1] = car.road.box;
      if (x0 > x + far || x1 < x - far || y0 > y + far || y1 < y - far) continue; // its road is nowhere near
      pointOnRoad(car.road, car.s, P);
      if (Math.abs(P[0] - x) > far || Math.abs(P[1] - y) > far) continue;
      pathPose(car, 0, AT);
      (near ??= []).push({ car, x: AT.x, y: AT.y, fx: AT.fx, fy: AT.fy, hl: (car.len / 2) * perM, hw: ((VEHICLES[car.kind].width + TRAM_WIDTH_M) / 2) * perM });
    }
    if (!near) return null;
    for (let d = front + 0.5; d <= reach; d += TRACK_STEP_M) {
      along(t, d, P);
      for (const c of near) {
        const dx = P[0] - c.x;
        const dy = P[1] - c.y;
        if (Math.abs(dx * c.fx + dy * c.fy) > c.hl || Math.abs(dy * c.fx - dx * c.fy) > c.hw) continue;
        along(t, d + 1, Q);
        const tx = Q[0] - P[0];
        const ty = Q[1] - P[1];
        return { d: d - front, car: c.car, headOn: tx * c.fx + ty * c.fy < -0.7 * Math.hypot(tx, ty) };
      }
    }
    return null;
  }

  step(dt: number, cars: readonly Car[] = []) {
    if (dt <= 0) return;
    for (const t of this.trams) {
      if (t.next === undefined) t.next = this.choose(t);
      if (t.dwell > 0) {
        t.dwell -= dt;
        t.v = 0;
        this.setZone(t);
        continue;
      }
      const remaining = t.dir === 1 ? t.line.length - t.s : t.s; // to the end, from its middle
      let v0 = TRAM_SPEED * t.speedFactor;
      let gap = Infinity;
      let leadV = 0;
      // Another tram ahead on this line, or on the one it goes on to.
      for (const o of this.trams) {
        if (o === t) continue;
        let ahead = NaN;
        if (o.line === t.line && o.dir === t.dir) ahead = (o.s - t.s) * t.dir;
        else if (t.next && o.line === t.next.line && o.dir === t.next.dir) ahead = remaining + (o.s - t.next.line.cum[t.next.i]) * t.next.dir;
        if (ahead > 0 && ahead - TRAM_LENGTH_M < gap) {
          gap = ahead - TRAM_LENGTH_M;
          leadV = o.v;
        }
      }
      if (t.next) {
        const n = t.next;
        const j = n.i + n.dir;
        const iEnd = t.dir === 1 ? t.line.xs.length - 1 : 0;
        let hx = t.line.xs[iEnd] - t.line.xs[iEnd - t.dir];
        let hy = t.line.ys[iEnd] - t.line.ys[iEnd - t.dir];
        let ox = n.line.xs[j] - n.line.xs[n.i];
        let oy = n.line.ys[j] - n.line.ys[n.i];
        const hl = Math.hypot(hx, hy) || 1;
        const ol = Math.hypot(ox, oy) || 1;
        hx /= hl;
        hy /= hl;
        ox /= ol;
        oy /= ol;
        v0 = Math.min(v0, bendSpeed(hx * ox + hy * oy, remaining - TRAM_LENGTH_M / 2));
      } else {
        // A terminus: pull up at the end of the line.
        gap = Math.min(gap, remaining - TRAM_LENGTH_M / 2 + TRAM_MIN_GAP - 1);
      }
      // Behind a car on the track, unless it has waited so long that it goes through (never through one head-on).
      const hit = this.carAhead(t, cars);
      if (hit && ((t.held ?? 0) < TRAM_PATIENCE_S || hit.headOn)) {
        if (hit.d + TRAM_MIN_GAP - 2 < gap) {
          gap = hit.d + TRAM_MIN_GAP - 2; // it stops 2 m short, not the longer gap it keeps to another tram
          leadV = 0;
          if (t.v < 0.5) {
            t.held = (t.held ?? 0) + dt;
            if (hit.headOn && t.held > HEAD_ON_WAIT_S && hit.car.v < 0.5) hit.car.inTheWay = true;
          }
        }
      } else if (t.v > 5) t.held = 0;
      const sStar = TRAM_MIN_GAP + Math.max(0, t.v * TRAM_HEADWAY + (t.v * (t.v - leadV)) / (2 * Math.sqrt(TRAM_ACCEL * TRAM_DECEL)));
      const free = 1 - (t.v / Math.max(v0, 0.1)) ** 4;
      const acc = gap === Infinity ? TRAM_ACCEL * free : TRAM_ACCEL * (free - (sStar / Math.max(gap, 0.1)) ** 2);
      t.v = Math.max(0, t.v + Math.max(-TRAM_HARD, Math.min(TRAM_ACCEL, acc)) * dt);
      t.s += t.dir * t.v * dt;
      if (t.s < 0 || t.s > t.line.length) this.pass(t);
      else if (t.next === null && t.v < 0.3 && (t.dir === 1 ? t.line.length - t.s : t.s) <= TRAM_LENGTH_M / 2 + 2.5) {
        // Stopped at the terminus: wait a while, then back the other way.
        t.dir = (t.dir * -1) as 1 | -1;
        t.prev = undefined;
        t.next = undefined;
        t.v = 0;
        t.dwell = TERMINUS_WAIT_S[0] + this.rng() * (TERMINUS_WAIT_S[1] - TERMINUS_WAIT_S[0]);
      }
      this.setZone(t);
    }
  }

  // The tram's middle ran off the end of its line: on to the line it chose (it has none: stays at the end).
  private pass(t: Tram) {
    const { line } = t;
    const atEnd = t.s > line.length;
    const over = atEnd ? t.s - line.length : -t.s;
    const next = t.next;
    if (!next) {
      t.s = atEnd ? line.length : 0;
      return;
    }
    t.prev = { line, s: atEnd ? line.length : 0, dir: t.dir, entry: next.line.cum[next.i] };
    t.line = next.line;
    t.dir = next.dir;
    t.s = next.line.cum[next.i] + next.dir * over;
    t.colour = next.line.colour;
    t.next = this.choose(t);
  }
}
