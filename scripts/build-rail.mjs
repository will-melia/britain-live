// Builds src/data/rail-network.json.gz: GB rail, Underground, light rail and trams as a connected
// graph that trains can follow.
// Run by hand when the track data needs refreshing: node scripts/build-rail.mjs
// Source: OpenStreetMap through the Overpass API (ODbL 1.0). Downloads are cached in .cache/rail/.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const ENDPOINT = "https://overpass-api.de/api/interpreter";
const CACHE = new URL("../.cache/rail/", import.meta.url);
const OUT = new URL("../src/data/rail-network.json.gz", import.meta.url);
// The northern edge stops above Thurso, the most northerly station: beyond it there is only sea.
const BOX = { south: 49.8, west: -8.7, north: 58.8, east: 1.9 };
const TILE_DEG = 1.5; // first tile size; a tile the server cannot manage is split in four
const SIMPLIFY_M = 2;
const SNAP_M = 200; // how far a station point may be from the tracks that serve it

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// One query, cached on disk. Null if the server gave up after `tries` attempts.
async function overpass(name, query, tries) {
  const file = new URL(`${name}.json`, CACHE);
  try {
    return JSON.parse(await readFile(file, "utf8")).elements;
  } catch {
    // not cached yet
  }
  for (let attempt = 1; attempt <= tries; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "User-Agent": "rail-build-script/1.0" },
      // Small declared limits make a busy server more willing to take the query.
      body: new URLSearchParams({ data: `[out:json][timeout:90][maxsize:134217728];${query}` }),
      signal: AbortSignal.timeout(180_000),
    }).catch((e) => ({ ok: false, status: e.message }));
    let status = res.status;
    if (res.ok) {
      const text = await res.text();
      // Overpass reports a query that ran out of time or memory with a 200 and a remark or a page.
      const json = text.startsWith("{") ? JSON.parse(text) : { remark: "not JSON" };
      if (!json.remark) {
        await writeFile(file, text);
        console.log(`${name}: ${json.elements.length} elements`);
        await pause(2000);
        return json.elements;
      }
      status = json.remark;
    }
    console.log(`${name}: ${status} (attempt ${attempt} of ${tries})`);
    if (attempt < tries) await pause(15_000 * attempt);
  }
  return null;
}

async function waysIn(south, west, north, east) {
  const name = (s, w, n, e) => `ways-${[s, w, n, e].map((v) => v.toFixed(4)).join(",")}`;
  const [lat, lon] = [(south + north) / 2, (west + east) / 2];
  const quarters = [[south, west, lat, lon], [south, lon, lat, east], [lat, west, north, lon], [lat, lon, north, east]];
  const small = north - south < 0.4;
  // A quarter already on disk means an earlier run had to split this tile: do not ask again.
  const split = !small && quarters.some((q) => existsSync(new URL(`${name(...q)}.json`, CACHE)));
  if (!split) {
    const found = await overpass(
      name(south, west, north, east),
      `way["railway"="rail"]["service"!~"^(yard|siding|spur)$"](${[south, west, north, east].join(",")});out body geom qt;`,
      small ? 8 : 3,
    );
    if (found) return found;
    if (small) throw new Error(`Overpass failed for ${name(south, west, north, east)}; run the script again to resume`);
  }
  const parts = [];
  for (const q of quarters) parts.push(...(await waysIn(...q)));
  return parts;
}

const metres = (a, b) => {
  const k = Math.cos(((a[1] + b[1]) * Math.PI) / 360);
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * 111_195;
};

// Closest point to p on segment a-b, as a fraction along it and a distance.
function project(p, a, b) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const dx = (b[0] - a[0]) * k;
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.min(1, Math.max(0, ((p[0] - a[0]) * k * dx + (p[1] - a[1]) * dy) / len)) : 0;
  const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { t, q, d: metres(p, q) };
}

// Douglas-Peucker.
function simplify(points) {
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    let worst = 0;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const { d } = project(points[i], points[from], points[to]);
      if (d > worst) [worst, at] = [d, i];
    }
    if (worst > SIMPLIFY_M) {
      keep.add(at);
      stack.push([from, at], [at, to]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

await mkdir(CACHE, { recursive: true });

const ways = new Map();
for (let south = BOX.south; south < BOX.north; south += TILE_DEG)
  for (let west = BOX.west; west < BOX.east; west += TILE_DEG) {
    const found = await waysIn(south, west, Math.min(south + TILE_DEG, BOX.north), Math.min(west + TILE_DEG, BOX.east));
    for (const w of found) ways.set(w.id, w);
  }
const all = [BOX.south, BOX.west, BOX.north, BOX.east].join(",");
// Underground, metros and light rail (DLR). Few enough to ask for in one go.
const metroWays = await overpass(
  "metro",
  `way["railway"~"^(subway|light_rail)$"]["service"!~"^(yard|siding|spur)$"](${all});out body geom qt;`,
  8,
);
if (!metroWays) throw new Error("Overpass failed for metro lines; run the script again to resume");
for (const w of metroWays) ways.set(w.id, w);
// Trams and their stops, which are mapped differently from stations.
const trams = await overpass(
  "trams",
  `(way["railway"="tram"]["service"!~"^(yard|siding|spur)$"](${all});node["railway"="tram_stop"](${all}););out body geom qt;`,
  8,
);
if (!trams) throw new Error("Overpass failed for trams; run the script again to resume");
for (const w of trams) if (w.type === "way") ways.set(w.id, w);
// Whitehaven Tunnel: still mapped as closed for repairs, with a reopening date of 13 December
// 2026. Without it trains go 270 km round. If it is still shut, no train will be timed through it.
const extraWays = await overpass("extra", "way(5940205);out body geom qt;", 8);
if (!extraWays) throw new Error("Overpass failed for extra ways; run the script again to resume");
for (const w of extraWays) ways.set(w.id, w);
const stopNodes = await overpass(
  "stations",
  `(node["railway"~"^(station|halt|junction)$"](${all});node["ref:tiploc"](${all}););out body;`,
  8,
);
if (!stopNodes) throw new Error("Overpass failed for stations; run the script again to resume");

// Node positions and the segments between them. dir: 1 = trains normally run a to b, -1 = b to a.
const pos = new Map();
const segments = [];
for (const w of ways.values()) {
  const preferred = w.tags["railway:preferred_direction"];
  // Tram tracks say which way they run with "oneway" instead.
  const oneWay = w.tags.railway === "tram" && w.tags.oneway === "yes";
  const dir = preferred === "forward" || (!preferred && oneWay) ? 1 : preferred === "backward" ? -1 : 0;
  w.nodes.forEach((id, i) => {
    pos.set(id, [w.geometry[i].lon, w.geometry[i].lat]);
    if (i) segments.push({ a: w.nodes[i - 1], b: id, dir, metro: w.tags.railway !== "rail", way: w.id, splits: [] });
  });
}

// Keep only pieces of network that reach a National Rail or metro station. This drops Irish and
// French lines inside the box, miniature railways and isolated stubs.
const parent = new Map();
const root = (n) => {
  while (parent.has(n)) {
    const p = parent.get(n);
    if (parent.has(p)) parent.set(n, parent.get(p));
    n = parent.get(n);
  }
  return n;
};
for (const s of segments) {
  const [a, b] = [root(s.a), root(s.b)];
  if (a !== b) parent.set(a, b);
}

// Spatial grid of segments, for snapping stations to the track beside them.
const CELL = 0.005;
const grid = new Map();
segments.forEach((s, i) => {
  const [a, b] = [pos.get(s.a), pos.get(s.b)];
  for (let x = Math.floor(Math.min(a[0], b[0]) / CELL); x <= Math.floor(Math.max(a[0], b[0]) / CELL); x++)
    for (let y = Math.floor(Math.min(a[1], b[1]) / CELL); y <= Math.floor(Math.max(a[1], b[1]) / CELL); y++) {
      const key = `${x},${y}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(i);
    }
});

// The nearest point on every track way within SNAP_M of each station.
const stations = [];
let virtual = 0;
for (const n of [...stopNodes, ...trams.filter((e) => e.type === "node")]) {
  const t = n.tags ?? {};
  const crs = t["ref:crs"];
  const tiploc = t["ref:tiploc"];
  // Underground and light rail stations (many also carry a "Z.." code) and tram stops.
  const metro = ["subway", "light_rail"].includes(t.station) || t.railway === "tram_stop";
  if (!t.name || (!crs && !tiploc && !metro && t.railway !== "junction")) continue;
  if (["tram", "miniature"].includes(t.station) && !crs) continue;
  const p = [n.lon, n.lat];
  const nearest = new Map();
  const [cx, cy] = [Math.floor(p[0] / CELL), Math.floor(p[1] / CELL)];
  for (let x = cx - 1; x <= cx + 1; x++)
    for (let y = cy - 1; y <= cy + 1; y++)
      for (const i of grid.get(`${x},${y}`) ?? []) {
        const s = segments[i];
        const hit = project(p, pos.get(s.a), pos.get(s.b));
        if (hit.d <= SNAP_M && !(nearest.get(s.way)?.d <= hit.d)) nearest.set(s.way, { ...hit, s });
      }
  if (!nearest.size) continue;
  const at = [...nearest.values()].map(({ t: along, q, s }) => {
    if (along < 0.01) return s.a;
    if (along > 0.99) return s.b;
    const id = `v${virtual++}`;
    pos.set(id, q);
    parent.set(id, root(s.a));
    s.splits.push({ along, id });
    return id;
  });
  stations.push({ name: t.name, crs, tiploc, metro: metro || undefined, lon: n.lon, lat: n.lat, at });
}

const served = new Set(stations.filter((s) => s.crs || s.metro).flatMap((s) => s.at.map(root)));
const adjacent = new Map();
const link = (a, b, dir, metro) => {
  if (a === b) return;
  const edge = { a, b, dir, metro, used: false };
  for (const n of [a, b]) {
    if (!adjacent.has(n)) adjacent.set(n, []);
    adjacent.get(n).push(edge);
  }
};
for (const s of segments) {
  if (!served.has(root(s.a))) continue;
  const chain = [s.a, ...s.splits.sort((x, y) => x.along - y.along).map((x) => x.id), s.b];
  for (let i = 1; i < chain.length; i++) link(chain[i - 1], chain[i], s.dir, s.metro);
}

// Join runs of plain track into single edges. Graph nodes are ends, points and station positions.
const stationAt = new Set(stations.flatMap((s) => s.at));
const along = (e, from) => (e.a === from ? e.dir : -e.dir);
const isNode = (n) => {
  const es = adjacent.get(n);
  if (es.length !== 2 || stationAt.has(n)) return true;
  const [x, y] = es;
  return x.metro !== y.metro || along(x, n) !== -along(y, n); // line type or direction changes here
};
const nodes = [];
const index = new Map();
const nodeIndex = (n) => {
  if (!index.has(n)) index.set(n, nodes.push(pos.get(n)) - 1);
  return index.get(n);
};
const edges = [];
for (const start of adjacent.keys()) {
  if (!isNode(start)) continue;
  for (const first of adjacent.get(start)) {
    if (first.used) continue;
    const points = [pos.get(start)];
    const dir = along(first, start);
    let edge = first;
    let here = start;
    for (;;) {
      edge.used = true;
      here = edge.a === here ? edge.b : edge.a;
      points.push(pos.get(here));
      if (isNode(here) || here === start) break;
      edge = adjacent.get(here).find((e) => e !== edge);
      if (edge.used) break;
    }
    edges.push({ a: nodeIndex(start), b: nodeIndex(here), dir, metro: first.metro, points: simplify(points) });
  }
}

// Coordinates are stored as integers in 1e-5 degrees (about 1 m), each edge's middle points as
// steps from the previous point.
const fix = ([lon, lat]) => [Math.round(lon * 1e5), Math.round(lat * 1e5)];
const packed = edges.map(({ a, b, dir, points }) => {
  let [x, y] = fix(nodes[a]);
  const steps = [];
  for (const p of points.slice(1, -1)) {
    const [px, py] = fix(p);
    steps.push(px - x, py - y);
    [x, y] = [px, py];
  }
  return [a, b, dir, ...steps];
});

const out = {
  source: "OpenStreetMap contributors, ODbL 1.0",
  built: new Date().toISOString().slice(0, 10),
  nodes: nodes.map(fix),
  edges: packed,
  metro: edges.flatMap((e, i) => (e.metro ? [i] : [])),
  stations: stations
    .map(({ name, crs, tiploc, metro, lon, lat, at }) => {
      const on = [...new Set(at.filter((n) => index.has(n)).map((n) => index.get(n)))];
      return { name, crs, tiploc, metro, at: fix([lon, lat]), nodes: on };
    })
    .filter((s) => s.nodes.length),
};
const gz = gzipSync(JSON.stringify(out), { level: 9 });
await writeFile(OUT, gz);
console.log(
  `${out.nodes.length} nodes, ${out.edges.length} edges, ${out.stations.length} stations ` +
    `(${out.stations.filter((s) => s.crs).length} with CRS), ${(gz.length / 1e6).toFixed(1)} MB`,
);
