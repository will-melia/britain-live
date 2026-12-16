// GB rail, Underground, light rail and trams as a graph, and routing along it. Server-side: the data file is several MB.
// Built by scripts/build-rail.mjs from OpenStreetMap (ODbL).
import { readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { bearing, metres, type LonLat, type TrainPath } from "./position.ts";

/** Integers are 1e-5 degrees. An edge is [from, to, preferred direction, dx, dy, ...]. */
export type RailData = {
  nodes: [number, number][];
  edges: number[][];
  /** Indexes of the edges that are Underground, metro, light rail or tram. */
  metro?: number[];
  stations: {
    name: string;
    crs?: string;
    tiploc?: string;
    /** An Underground or light rail station, or a tram stop. */
    metro?: boolean;
    at: [number, number];
    nodes: number[];
  }[];
};

export type Station = Omit<RailData["stations"][number], "at"> & { at: LonLat };

/** One timed stop or passing point. Times are ms since the epoch. */
export type Stop = {
  /** Station name, CRS code ("KGX") or TIPLOC. */
  station: string;
  time: number;
  /** When the train leaves again, if it waits here. */
  depart?: number;
};

const AGAINST_DIRECTION = 1.3; // cost factor for running wrong way on a track
const SHARP_TURN_DEG = 60; // a train cannot turn more than this at a junction...
const REVERSAL_M = 3000; // ...except by reversing, which only wins when there is no other way
// Cost factor for a main line train on metro track and the other way round. Some track is shared.
const OTHER_NETWORK = 3;
const SHORT_OF_STATION = 3; // cost per metre between where a train stops and the station point
const SAME_PLACE_M = 600; // same-named stations this close are one place

// A directed edge is edge * 2 (from -> to) or edge * 2 + 1 (to -> from).
type Edge = {
  from: number;
  to: number;
  dir: number;
  metro: boolean;
  pts: LonLat[];
  len: number;
  turn: [number, number];
};

export type RailNetwork = ReturnType<typeof createNetwork>;

const normalise = (name: string) =>
  name
    .toLowerCase()
    .replace(/\b(rail|railway) station\b|\bstation$/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "");

// Both TfL and OpenStreetMap add notes to names: "Abbey Wood (London)", "New Cross ELL",
// "Victoria Underground Station", "Hammersmith (District and Piccadilly lines)".
const plainName = (name: string) =>
  name.replace(/\([^)]*\)/g, "").replace(/(-Underground| ELL| Underground Station| DLR Station| Tram Stop)\s*$/, "");

export function createNetwork(data: RailData) {
  const nodes: LonLat[] = data.nodes.map(([x, y]) => [x / 1e5, y / 1e5]);
  const out: number[][] = nodes.map(() => []);

  // Heading over the first few metres, so a tiny stub segment does not decide a junction angle.
  const headingFrom = (pts: LonLat[]) => {
    let i = 1;
    while (i < pts.length - 1 && metres(pts[0], pts[i]) < 10) i++;
    return bearing(pts[0], pts[i]);
  };

  const metroEdges = new Set(data.metro);

  const edges: Edge[] = data.edges.map(([from, to, dir, ...steps], n) => {
    let [x, y] = data.nodes[from];
    const pts: LonLat[] = [nodes[from]];
    for (let i = 0; i < steps.length; i += 2) {
      x += steps[i];
      y += steps[i + 1];
      pts.push([x / 1e5, y / 1e5]);
    }
    pts.push(nodes[to]);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += metres(pts[i - 1], pts[i]);
    out[from].push(n * 2);
    out[to].push(n * 2 + 1);
    // Departure heading for each direction.
    const turn: [number, number] = [headingFrom(pts), headingFrom([...pts].reverse())];
    return { from, to, dir, metro: metroEdges.has(n), pts, len, turn };
  });

  // Which connected piece of track each node is on, so we never search for what cannot be reached.
  const piece = nodes.map((_, i) => i);
  const pieceOf = (n: number) => {
    while (piece[n] !== n) n = piece[n] = piece[piece[n]];
    return n;
  };
  for (const e of edges) piece[pieceOf(e.from)] = pieceOf(e.to);

  const head = (d: number) => (d & 1 ? edges[d >> 1].from : edges[d >> 1].to);
  const points = (d: number) => (d & 1 ? [...edges[d >> 1].pts].reverse() : edges[d >> 1].pts);

  function cost(prev: number | null, next: number, metro: boolean): number {
    const e = edges[next >> 1];
    let c = e.len * (e.dir !== 0 && e.dir === (next & 1 ? 1 : -1) ? AGAINST_DIRECTION : 1);
    if (e.metro !== metro) c *= OTHER_NETWORK;
    if (prev !== null) {
      const arriving = (edges[prev >> 1].turn[(prev & 1) ^ 1] + 180) % 360;
      const deflection = Math.abs(((edges[next >> 1].turn[next & 1] - arriving + 540) % 360) - 180);
      if (deflection > SHARP_TURN_DEG) c += REVERSAL_M;
    }
    return c;
  }

  // --- stations ---

  const byKey = new Map<string, Station[]>();
  const stations: Station[] = data.stations.map((s) => ({ ...s, at: [s.at[0] / 1e5, s.at[1] / 1e5] }));
  // Names first: "Ash" is a station, and only then might a three-letter string be a CRS code.
  for (const kind of ["name", "crs", "tiploc"] as const) {
    for (const s of stations) {
      const value = s[kind];
      if (!value) continue;
      // OSM sometimes lists several codes as "AAA;BBB".
      for (const v of value.split(";")) {
        const keys =
          kind === "name"
            ? new Set([`name:${normalise(v)}`, `name:${normalise(plainName(v))}`])
            : [`${kind}:${v.trim().toUpperCase()}`];
        for (const key of keys) byKey.set(key, [...(byKey.get(key) ?? []), s]);
      }
    }
  }

  /** Every station that `query` could mean. */
  function matches(query: string): Station[] {
    const code = query.trim().toUpperCase();
    const plain = normalise(plainName(query));
    // "Waterloo" from TfL is "London Waterloo" on the map, and there is another one near Liverpool.
    const named = new Set([
      ...(byKey.get(`name:${normalise(query)}`) ?? byKey.get(`name:${plain}`) ?? []),
      ...(byKey.get(`name:london${plain}`) ?? []),
    ]);
    const found = named.size
      ? [...named]
      : (byKey.get(`crs:${code}`) ??
        byKey.get(`tiploc:${code}`) ??
        // And the other way round: "London Charing Cross" is plain "Charing Cross" on the map.
        byKey.get(`name:${plain.replace(/^london/, "")}`) ??
        []);
    // A station beats a track junction named after it: "Willesden Junction (Acton Branch)".
    const stops = found.filter((s) => s.crs || s.metro);
    return stops.length ? stops : found;
  }

  /** How far `s` is from the stops around it: from each group of possible places, the nearest. */
  const detour = (s: Station, around: LonLat[][]) =>
    around.reduce((sum, places) => sum + Math.min(...places.map((p) => metres(s.at, p))), 0);

  /**
   * The station called `query`. Where several share a name, the one that best fits between the
   * stops `around` it, then the one on the right network (main line, or `metro`). A CRS or
   * TIPLOC code avoids the guesswork.
   */
  function findStation(query: string, around: LonLat[][] = [], metro = false): Station | null {
    let found = matches(query);
    if (!found.length) return null;
    if (around.length) {
      const best = found.reduce((a, b) => (detour(b, around) < detour(a, around) ? b : a));
      found = found.filter((s) => metres(s.at, best.at) < SAME_PLACE_M);
    }
    const preferred = found.filter((s) => (metro ? s.metro : s.crs && !s.metro));
    if (preferred.length) found = preferred;
    // One station can be mapped as several points: serve all the tracks of those close by.
    const first = found[0];
    const same = found.filter((s) => metres(s.at, first.at) < SAME_PLACE_M);
    return { ...first, nodes: [...new Set(same.flatMap((s) => s.nodes))] };
  }

  // --- routing ---

  /** One way of having reached a stop: the track we arrived on and how we got there. */
  type Arrival = { d: number | null; node: number; cost: number; legs: number[]; from: Arrival | null };

  /**
   * A* from every way of having reached the previous stop to every platform of the next one.
   * All the arrivals are kept, because the cheapest platform can be a dead end for the leg after.
   */
  function route(starts: Arrival[], left: Station, goal: Station, metro: boolean): Arrival[] {
    // Neighbouring stations can reach some of the same track. The train must still move on.
    const shared = new Set(goal.name === left.name ? [] : left.nodes);
    const targets = new Set(goal.nodes.filter((n) => !shared.has(n)));
    const staying = starts.filter((a) => goal.nodes.includes(a.node));
    if (staying.length && (goal.name === left.name || !targets.size)) return staying;

    const best = new Map<number, number>();
    const came = new Map<number, number>();
    const origin = new Map<number, Arrival>();
    const heap: [number, number, number][] = []; // [estimate, cost, directed edge]
    const push = (item: [number, number, number]) => {
      let i = heap.push(item) - 1;
      while (i > 0) {
        const up = (i - 1) >> 1;
        if (heap[up][0] <= item[0]) break;
        heap[i] = heap[up];
        i = up;
      }
      heap[i] = item;
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        let i = 0;
        for (;;) {
          let child = 2 * i + 1;
          if (child >= heap.length) break;
          if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
          if (heap[child][0] >= last[0]) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = last;
      }
      return top;
    };
    const open = (d: number, c: number, prev: number, start: Arrival) => {
      if (c >= (best.get(d) ?? Infinity)) return;
      best.set(d, c);
      came.set(d, prev);
      origin.set(d, start);
      // Straight-line distance never overestimates (the margin covers the station's size).
      push([c + Math.max(0, metres(nodes[head(d)], goal.at) - 500), c, d]);
    };

    for (const a of starts) for (const d of out[a.node]) open(d, a.cost + cost(a.d, d, metro), -1, a);
    const found: Arrival[] = [];
    let limit = Infinity; // once one platform is reached, look a bit further for the others
    while (heap.length && heap[0][0] <= limit) {
      const [, c, d] = pop();
      if (c > best.get(d)!) continue;
      if (targets.has(head(d))) {
        const legs = [d];
        for (let p = came.get(d)!; p >= 0; p = came.get(p)!) legs.push(p);
        const short = SHORT_OF_STATION * metres(nodes[head(d)], goal.at);
        found.push({ d, node: head(d), cost: c + short, legs: legs.reverse(), from: origin.get(d)! });
        limit = Math.min(limit, c + REVERSAL_M);
      }
      for (const next of out[head(d)])
        if (next !== (d ^ 1)) open(next, c + cost(d, next, metro), d, origin.get(d)!);
    }
    return found;
  }

  /**
   * Turns a list of timed stops into a path along the track. Stops whose station we do not know,
   * or cannot reach by rail, are listed in `skipped` and the train runs past them. Set `metro`
   * for an Underground, light rail or tram service.
   */
  function trainPath(stops: Stop[], { metro = false } = {}): { path: TrainPath; skipped: string[] } {
    const skipped: string[] = [];
    const reached: { stop: Stop; arrivals: Arrival[] }[] = [];
    let previous: Station | null = null;

    // Feeds do not promise order or sense in their times.
    const timed: Stop[] = [];
    for (const stop of stops) {
      if (Number.isFinite(stop.time)) timed.push(stop);
      else skipped.push(stop.station);
    }
    timed.sort((a, b) => a.time - b.time);

    // How many stops each piece of track serves, so that one odd stop (even the first) cannot
    // strand the train. A station can touch several pieces, where lines cross without joining.
    const serving = new Map<number, number>();
    for (const stop of timed)
      for (const p of new Set((findStation(stop.station, [], metro)?.nodes ?? []).map(pieceOf)))
        serving.set(p, (serving.get(p) ?? 0) + 1);
    const most = Math.max(0, ...serving.values());

    for (const [i, stop] of timed.entries()) {
      // Namesakes are told apart by the stops either side.
      const next = timed.slice(i + 1).map((s) => matches(s.station)).find((m) => m.length);
      const around = [previous ? [previous.at] : [], next?.map((s) => s.at) ?? []].filter((g) => g.length);
      const station = findStation(stop.station, around, metro);
      const last = reached[reached.length - 1];
      // Only platforms on track that leads on from where the train is, so that nothing
      // unreachable is ever searched for.
      const open = last && new Set(last.arrivals.map((a) => pieceOf(a.node)));
      const usable = (station?.nodes ?? []).filter((n) =>
        open ? open.has(pieceOf(n)) : serving.get(pieceOf(n)) === most,
      );
      const arrivals: Arrival[] = !station || !usable.length
        ? []
        : last
          ? route(last.arrivals, previous!, { ...station, nodes: usable }, metro)
          : usable.map((node) => {
              const cost = SHORT_OF_STATION * metres(nodes[node], station.at);
              return { d: null, node, cost, legs: [], from: null };
            });
      if (!arrivals.length) {
        skipped.push(stop.station);
        continue;
      }
      reached.push({ stop, arrivals });
      previous = station;
    }

    // Work back from the cheapest final platform to the one used at each earlier stop.
    const chosen: Arrival[] = [];
    let at = reached[reached.length - 1]?.arrivals.reduce((a, b) => (b.cost < a.cost ? b : a));
    for (let i = reached.length - 1; i >= 0; i--) {
      chosen[i] = at!;
      // A repeated stop reuses the same arrival, so only step back past a leg that moved.
      if (i > 0 && !reached[i - 1].arrivals.includes(at!)) at = at!.from!;
    }

    const coords: LonLat[] = [];
    const dist: number[] = [];
    const keys: [number, number][] = [];
    const append = (p: LonLat) => {
      const last = coords[coords.length - 1];
      if (last && last[0] === p[0] && last[1] === p[1]) return;
      dist.push(last ? dist[dist.length - 1] + metres(last, p) : 0);
      coords.push(p);
    };
    reached.forEach(({ stop }, i) => {
      if (chosen[i] !== chosen[i - 1]) for (const d of chosen[i].legs) for (const p of points(d)) append(p);
      // The first stop has no track under it yet: it is at distance 0.
      const here = dist[dist.length - 1] ?? 0;
      // Never back in time: a departure can overlap the next arrival.
      const add = (t: number) => keys.push([Math.max(t, keys[keys.length - 1]?.[0] ?? t), here]);
      add(stop.time);
      if (stop.depart !== undefined && Number.isFinite(stop.depart)) add(stop.depart);
    });
    return { path: { coords, dist, keys }, skipped };
  }

  return { findStation, trainPath, stationCount: stations.length };
}

let cached: RailNetwork | null = null;

export function railNetwork(): RailNetwork {
  if (!cached) {
    const file = path.join(process.cwd(), "src/data/rail-network.json.gz");
    cached = createNetwork(JSON.parse(gunzipSync(readFileSync(file)).toString()) as RailData);
  }
  return cached;
}
