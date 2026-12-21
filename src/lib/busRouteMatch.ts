// Fits TfL's bus route geometry to the simulated road network, so a bus on a route takes the turns that keep it on
// it. Pure code, so it can be tested.
//
// Matching is by closeness and heading: a place on a road is on a route when the route's line passes within a few
// metres of it, running the same way. That gives each road the routes it carries in each direction (for how many
// buses it gets, their numbers, and which stops they serve). For turns, the roads ahead of each way out are walked
// for FOLLOW_M metres and the way that stays closest to the bus's route wins. A way that no route matches leaves
// things as they were: the bus drives on like any other vehicle.

import { inBusArea, ROUTE_TILE_Z, type BusLine } from "./busRoutesParse.ts";
import { mercX, mercY, unitsPerMetre, type Network, type Road } from "./trafficNetwork.ts";

const TOL_M = 12; // TfL's line and the map's road line are rarely this far apart
const SERVICE_TOL_M = 7; // a service road beside a street is not the street
const ALIGN = 0.75; // cosine: route and road run within about 40 degrees of each other
const SAMPLE_M = 8;
const ON_ROAD_SHARE = 0.7; // a road carries a route when this much of it matches,
const ON_ROAD_M = 60; // or an unbroken stretch this long does (a route joining or leaving part way)
const STOP_M = 30; // a map stop post this near a route's stop is that stop
const FOLLOW_AT_M = [8, 14, 20, 26, 32]; // how far along a way out it is checked
const FOLLOW_ROADS = 5; // short pieces are walked through, this many at most
const CELL = 40 * unitsPerMetre(mercY(51.5));

export type RoadRoutes = { ver: number; f: string[]; b: string[] }; // lines running forwards and backwards
export type Exit = { road: Road; i: number; dir: 1 | -1; dot: number };
export type Exits = (road: Road, dir: 1 | -1, at?: number) => Exit[];

type Seg = { x0: number; y0: number; x1: number; y1: number; ux: number; uy: number; line: string };
const cell = (ix: number, iy: number) => ix * 4194304 + iy;

export class RouteIndex {
  private segs = new Map<number, Seg[]>();
  private posts = new Map<number, { x: number; y: number; line: string }[]>();
  private seen = new Set<string>();

  // Adds routes (again is fine: what is already there is left alone). Returns true if anything was new.
  add(lines: BusLine[]): boolean {
    const before = this.seen.size;
    for (const { id, paths, stops } of lines) {
      for (const p of paths) {
        for (let i = 0; i + 3 < p.length; i += 2) {
          const key = `${id}|${p[i]},${p[i + 1]},${p[i + 2]},${p[i + 3]}`;
          if (this.seen.has(key)) continue;
          this.seen.add(key);
          const x0 = mercX(p[i]);
          const y0 = mercY(p[i + 1]);
          const x1 = mercX(p[i + 2]);
          const y1 = mercY(p[i + 3]);
          const l = Math.hypot(x1 - x0, y1 - y0);
          if (!l) continue;
          const seg = { x0, y0, x1, y1, ux: (x1 - x0) / l, uy: (y1 - y0) / l, line: id };
          for (let ix = Math.floor(Math.min(x0, x1) / CELL); ix <= Math.floor(Math.max(x0, x1) / CELL); ix++)
            for (let iy = Math.floor(Math.min(y0, y1) / CELL); iy <= Math.floor(Math.max(y0, y1) / CELL); iy++) {
              const list = this.segs.get(cell(ix, iy));
              if (list) list.push(seg);
              else this.segs.set(cell(ix, iy), [seg]);
            }
        }
      }
      for (let i = 0; i + 1 < stops.length; i += 2) {
        const key = `${id}@${stops[i]},${stops[i + 1]}`;
        if (this.seen.has(key)) continue;
        this.seen.add(key);
        const post = { x: mercX(stops[i]), y: mercY(stops[i + 1]), line: id };
        const k = cell(Math.floor(post.x / CELL), Math.floor(post.y / CELL));
        const list = this.posts.get(k);
        if (list) list.push(post);
        else this.posts.set(k, [post]);
      }
    }
    return this.seen.size > before;
  }

  // Calls fn with every route segment within tol (Mercator units) of the point, and how far it is.
  private near(x: number, y: number, tol: number, fn: (s: Seg, d: number) => void) {
    for (let ix = Math.floor((x - tol) / CELL); ix <= Math.floor((x + tol) / CELL); ix++)
      for (let iy = Math.floor((y - tol) / CELL); iy <= Math.floor((y + tol) / CELL); iy++)
        for (const s of this.segs.get(cell(ix, iy)) ?? []) {
          const dx = s.x1 - s.x0;
          const dy = s.y1 - s.y0;
          const t = Math.min(1, Math.max(0, ((x - s.x0) * dx + (y - s.y0) * dy) / (dx * dx + dy * dy)));
          const d = Math.hypot(x - s.x0 - dx * t, y - s.y0 - dy * t);
          if (d <= tol) fn(s, d);
        }
  }

  // How far (metres) the line runs from this point, going this way (hx, hy: unit heading), or null if not close.
  distance(line: string, x: number, y: number, hx: number, hy: number, tolM: number, perM: number): number | null {
    let best = Infinity;
    this.near(x, y, tolM * perM, (s, d) => {
      if (s.line === line && s.ux * hx + s.uy * hy >= ALIGN && d < best) best = d;
    });
    return best === Infinity ? null : best / perM;
  }

  // The lines passing this point with the heading, and against it.
  linesAt(x: number, y: number, hx: number, hy: number, tolM: number, perM: number, f: Set<string>, b: Set<string>) {
    this.near(x, y, tolM * perM, (s) => {
      const dot = s.ux * hx + s.uy * hy;
      if (dot >= ALIGN) f.add(s.line);
      else if (dot <= -ALIGN) b.add(s.line);
    });
  }

  stopsNear(x: number, y: number, m: number, perM: number): Set<string> {
    const r = m * perM;
    const out = new Set<string>();
    for (let ix = Math.floor((x - r) / CELL); ix <= Math.floor((x + r) / CELL); ix++)
      for (let iy = Math.floor((y - r) / CELL); iy <= Math.floor((y + r) / CELL); iy++)
        for (const p of this.posts.get(cell(ix, iy)) ?? []) if (Math.hypot(p.x - x, p.y - y) <= r) out.add(p.line);
    return out;
  }
}

// The point s metres along a road and the road's heading there.
function at(road: Road, s: number): [number, number, number, number] {
  const { cum, xs, ys } = road;
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const t = Math.min(1, Math.max(0, (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
  const dx = xs[i] - xs[i - 1];
  const dy = ys[i] - ys[i - 1];
  const l = Math.hypot(dx, dy) || 1;
  return [xs[i - 1] + dx * t, ys[i - 1] + dy * t, dx / l, dy / l];
}

// The routes along a road, each way.
export function routesOnRoad(index: RouteIndex, road: Road): { f: string[]; b: string[] } {
  const n = Math.max(3, Math.ceil(road.length / SAMPLE_M));
  const tol = road.cls === "service" ? SERVICE_TOL_M : TOL_M;
  // Per line and way: samples matched in all, in the current unbroken stretch, and in the longest.
  const seen = [new Map<string, { all: number; run: number; most: number; last: number }>(), new Map<string, { all: number; run: number; most: number; last: number }>()];
  const found = [new Set<string>(), new Set<string>()];
  for (let k = 0; k < n; k++) {
    const [x, y, hx, hy] = at(road, ((k + 0.5) / n) * road.length);
    found[0].clear();
    found[1].clear();
    index.linesAt(x, y, hx, hy, tol, road.perM, found[0], found[1]);
    for (const side of [0, 1])
      for (const line of found[side]) {
        const c = seen[side].get(line) ?? { all: 0, run: 0, most: 0, last: -2 };
        c.run = c.last === k - 1 ? c.run + 1 : 1;
        c.last = k;
        c.all++;
        c.most = Math.max(c.most, c.run);
        seen[side].set(line, c);
      }
  }
  const step = road.length / n;
  const keep = (side: number) => [...seen[side]].filter(([, c]) => c.all >= n * ON_ROAD_SHARE || c.most * step >= ON_ROAD_M).map(([line]) => line);
  return { f: road.oneway === -1 ? [] : keep(0), b: road.oneway === 1 ? [] : keep(1) };
}

export const routesFor = (road: Road, dir: 1 | -1): string[] | undefined => road.busRoutes && (dir === 1 ? road.busRoutes.f : road.busRoutes.b);

// Sets road.busRoutes, and each stop's lines, on the roads that route data has been read for. version gives the
// version of the data round a road (undefined: none yet); a road tagged with that version is left alone.
export function annotate(net: Network, index: RouteIndex, version: (road: Road) => number | undefined) {
  for (const road of net.roads) {
    const ver = version(road);
    if (ver === undefined || road.busRoutes?.ver === ver || road.cls === "motorway") continue;
    road.busRoutes = { ver, ...routesOnRoad(index, road) };
    for (const stop of road.stops ?? []) {
      const lines = routesFor(road, stop.dir)!;
      const here = index.stopsNear(stop.x, stop.y, STOP_M, road.perM);
      const called = lines.filter((l) => here.has(l));
      stop.lines = called.length ? called : undefined;
    }
  }
}

// How far off the line (mean metres) the best way on from vertex i of a road, going dir, stays for the next
// FOLLOW_M metres, or null if every way leaves it. A way on may turn off at any junction, part way or at an end.
export function followCost(index: RouteIndex, line: string, road: Road, i: number, dir: 1 | -1, exits: Exits): number | null {
  const walk = (r: Road, from: number, d: 1 | -1, gone: number, k: number, sum: number, depth: number): number | null => {
    const avail = d === 1 ? r.length - from : from;
    const sums = [sum]; // sums[n]: after n more samples on this road
    let lost = Infinity; // how far along this road the line was lost
    let j = k;
    for (; j < FOLLOW_AT_M.length && FOLLOW_AT_M[j] - gone <= avail; j++) {
      const [x, y, hx, hy] = at(r, from + d * (FOLLOW_AT_M[j] - gone));
      const off = index.distance(line, x, y, hx * d, hy * d, TOL_M, r.perM);
      if (off === null) {
        lost = FOLLOW_AT_M[j] - gone;
        break;
      }
      sums.push(sums[j - k] + off);
    }
    if (j === FOLLOW_AT_M.length) return sums[j - k] / j;
    let best: number | null = null;
    const turn = (e: Exit, dist: number, n: number) => {
      const c = walk(e.road, e.road.cum[e.i], e.dir, gone + dist, k + n, sums[n], depth + 1);
      if (c !== null && (best === null || c < best)) best = c;
    };
    if (depth < FOLLOW_ROADS) {
      // Off part way along, before the place it was lost or the samples ran out.
      for (let v = 1; v + 1 < r.cum.length; v++) {
        const dist = (r.cum[v] - from) * d;
        if (dist <= 1 || dist > Math.min(lost, FOLLOW_AT_M[FOLLOW_AT_M.length - 1] - gone)) continue;
        let n = 0;
        while (n < sums.length - 1 && FOLLOW_AT_M[k + n] - gone <= dist) n++;
        for (const e of exits(r, d, v)) turn(e, dist, n);
      }
    }
    if (lost < Infinity) return best;
    const onward = depth < FOLLOW_ROADS ? exits(r, d) : [];
    // A way that ends before it could be checked counts, but behind any that runs on.
    if (!onward.length) return best ?? (j ? sums[j - k] / j + TOL_M : null);
    for (const e of onward) turn(e, avail, j - k);
    return best;
  };
  return walk(road, road.cum[i], dir, 0, 0, 0, 0);
}

const SWITCH_M = 40; // a bus keeps its number over shorter pieces that are not matched

// The route a bus carries on with where it now is: its own while that still runs here, else one that does.
export function routeHere(index: RouteIndex, route: string | undefined, road: Road, s: number, dir: 1 | -1, rng: () => number): string | undefined {
  const lines = routesFor(road, dir);
  if (!lines) return route;
  const [x, y, hx, hy] = at(road, Math.min(road.length, Math.max(0, s + dir * 6)));
  const runs = (line: string) => index.distance(line, x, y, hx * dir, hy * dir, TOL_M, road.perM) !== null;
  if (route && (runs(route) || road.length < SWITCH_M)) return route;
  const here = lines.filter(runs);
  return here.length ? here[Math.floor(rng() * here.length)] : undefined;
}

// The way that keeps a bus on its route: off the road at a junction part way along it (at), or else off its end.
// junctions are the road's inner vertices where others meet it. Null if the route is not followed by any way.
export function routeTurn(
  index: RouteIndex,
  line: string,
  road: Road,
  s: number,
  dir: 1 | -1,
  junctions: number[],
  exits: Exits,
): (Exit & { at?: number }) | null {
  const best = (list: Exit[]) => {
    let found: Exit | null = null;
    let low = Infinity;
    for (const e of list) {
      const c = followCost(index, line, e.road, e.i, e.dir, exits);
      if (c !== null && c < low) {
        low = c;
        found = e;
      }
    }
    return found;
  };
  for (let k = 0; k < junctions.length; k++) {
    const v = junctions[dir === 1 ? k : junctions.length - 1 - k];
    if ((road.cum[v] - s) * dir <= 1) continue;
    if (followCost(index, line, road, v, dir, exits) !== null) continue; // carries straight on here
    const off = best(exits(road, dir, v));
    if (off) return { ...off, at: v };
  }
  return best(exits(road, dir));
}

// Buses keep to their routes: on a road with routes more of the cars are buses the more routes it has, and on a
// road known to have none a bus is mostly something else. With no route data (lines undefined), nothing changes.
export function routeKind<K extends string>(kind: K, lines: string[] | undefined, allowsBus: boolean, full: boolean, r: number): K | "bus" | "hatchback" {
  if (!lines) return kind;
  if (!lines.length) return kind === "bus" && full && r < 0.9 ? "hatchback" : kind;
  if (allowsBus && (kind === "hatchback" || kind === "saloon") && r < Math.min(0.2, 0.025 * lines.length)) return "bus";
  return kind;
}

type Region = { x: number; y: number; radiusM: number };
type Tile = { complete: boolean; asked: number; loading: boolean };
const RETRY_MS = 60_000;
const MAX_TILES = 12; // asked for at once: a few kilometres round the view

// The browser's side: asks our own server for the route tiles round the view, and tags the roads with them.
export class BusRouteOverlay {
  readonly index = new RouteIndex();
  private tiles = new Map<string, Tile>();
  private have = new Map<string, number>(); // tiles whose routes are in the index -> version of what is there
  private complete = false; // the server's copy has every route
  private onData: () => void;
  private get: (url: string) => Promise<Response>;

  constructor(onData: () => void, get: (url: string) => Promise<Response> = (url) => fetch(url)) {
    this.onData = onData;
    this.get = get;
  }

  // Asks for the tiles the view needs and does not have, or had only in part. Cheap to call often.
  request(region: Region, now = Date.now()) {
    const n = 2 ** ROUTE_TILE_Z;
    const reach = region.radiusM * unitsPerMetre(region.y);
    const wanted: { x: number; y: number; d: number }[] = [];
    for (let x = Math.floor((region.x - reach) * n); x <= Math.floor((region.x + reach) * n); x++)
      for (let y = Math.floor((region.y - reach) * n); y <= Math.floor((region.y + reach) * n); y++)
        if (inBusArea(x, y)) wanted.push({ x, y, d: Math.hypot((x + 0.5) / n - region.x, (y + 0.5) / n - region.y) });
    for (const { x, y } of wanted.sort((a, b) => a.d - b.d).slice(0, MAX_TILES)) {
      const key = `${x}/${y}`;
      const tile = this.tiles.get(key) ?? { complete: false, asked: -Infinity, loading: false };
      this.tiles.set(key, tile);
      if (tile.complete || tile.loading || now - tile.asked < RETRY_MS) continue;
      tile.asked = now;
      tile.loading = true;
      void this.load(key, x, y, tile);
    }
  }

  private async load(key: string, x: number, y: number, tile: Tile) {
    try {
      const res = await this.get(`/api/bus-routes?x=${x}&y=${y}`);
      if (!res.ok) return;
      const body = (await res.json()) as { routes: BusLine[]; complete: boolean };
      tile.complete = this.complete = body.complete;
      const fresh = this.index.add(body.routes);
      const ver = this.have.get(key) ?? 0;
      if (fresh || (!ver && body.complete)) {
        this.have.set(key, ver + 1);
        this.onData();
      }
    } catch {
      // Offline or the server is busy: asked again later.
    } finally {
      tile.loading = false;
    }
  }

  // Tags the network's roads with what has arrived. Roads with no data yet are left alone.
  apply(net: Network) {
    if (!this.have.size) return;
    const n = 2 ** ROUTE_TILE_Z;
    annotate(net, this.index, (road) => this.have.get(`${Math.floor(road.xs[0] * n)}/${Math.floor(road.ys[0] * n)}`));
  }

  // Whether a road with no routes really has none, or just none fetched yet.
  get full() {
    return this.complete;
  }
}
