// London bus route geometry from the TfL Unified API, boiled down to what the simulated buses need, and cut into
// map tiles so a browser only gets the routes near what it looks at. Pure code (server and browser), so it can be
// tested.

// Coordinates are flat lists [lon, lat, lon, lat, ...]. Each path is one direction of the route, in driving order.
export type BusLine = { id: string; paths: number[][]; stops: number[] };

// Routes are served to the browser by map tile at this zoom (about 3 km across in London).
export const ROUTE_TILE_Z = 13;
// How far beyond its tile a tile's routes reach, so a road at the edge still has its whole route.
export const ROUTE_TILE_MARGIN_M = 100;
// Where London's buses run. Outside it there is no route data, and simulated buses behave as before.
export const BUS_AREA = { west: -0.62, south: 51.24, east: 0.34, north: 51.73 } as const;

const SIMPLIFY_M = 2;
const M_PER_DEG = 111_320;

// The line ids worth fetching, lowest numbers first (those are mostly inner London, so the middle fills first).
// Night (N...) and school (6xx) routes are left out: they do not run for most of the day.
export function parseLineIds(body: unknown): string[] {
  if (!Array.isArray(body)) throw new Error("TfL sent no list of bus lines");
  const ids = body
    .map((l) => (l as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === "string" && /^[a-z0-9]{1,6}$/i.test(id))
    .filter((id) => !/^n\d/i.test(id) && !/^6\d\d$/.test(id));
  if (!ids.length) throw new Error("TfL sent no bus lines");
  const rank = (id: string) => (/^\d+$/.test(id) ? Number(id) : 10_000);
  return [...new Set(ids)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "en", { numeric: true }));
}

const round = (v: number) => Math.round(v * 1e5) / 1e5; // about a metre

// Drops points that lie within SIMPLIFY_M of the line through their neighbours (Douglas-Peucker).
export function simplify(points: [number, number][]): [number, number][] {
  if (points.length < 3) return points;
  const kx = M_PER_DEG * Math.cos((points[0][1] * Math.PI) / 180);
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = (points[b][0] - points[a][0]) * kx;
    const dy = (points[b][1] - points[a][1]) * M_PER_DEG;
    const l2 = dx * dx + dy * dy;
    let worst = SIMPLIFY_M;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = (points[i][0] - points[a][0]) * kx;
      const py = (points[i][1] - points[a][1]) * M_PER_DEG;
      const t = l2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / l2)) : 0;
      const d = Math.hypot(px - dx * t, py - dy * t);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const isPoint = (p: unknown): p is [number, number] => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// The answer of /Line/{id}/Route/Sequence/all. Each lineStrings entry is a JSON string holding a list of lines.
export function parseRouteSequence(id: string, body: unknown): BusLine {
  const b = body as { lineStrings?: unknown[]; stopPointSequences?: { stopPoint?: { id?: string; lat?: number; lon?: number }[] }[] };
  const paths: number[][] = [];
  const seen = new Set<string>();
  for (const text of b?.lineStrings ?? []) {
    if (typeof text !== "string") continue;
    let lines: unknown;
    try {
      lines = JSON.parse(text);
    } catch {
      continue;
    }
    if (!Array.isArray(lines)) continue;
    for (const line of lines) {
      if (!Array.isArray(line)) continue;
      const points = line.filter(isPoint).map((p): [number, number] => [round(p[0]), round(p[1])]);
      if (points.length < 2) continue;
      const flat = simplify(points).flat();
      const key = flat.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push(flat);
    }
  }
  if (!paths.length) throw new Error(`TfL sent no route line for bus ${id}`);
  const stops = new Map<string, [number, number]>();
  for (const sequence of b?.stopPointSequences ?? [])
    for (const s of sequence.stopPoint ?? [])
      if (s.id && Number.isFinite(s.lat) && Number.isFinite(s.lon)) stops.set(s.id, [round(s.lon!), round(s.lat!)]);
  return { id, paths, stops: [...stops.values()].flat() };
}

export const tileX = (lon: number, z = ROUTE_TILE_Z) => Math.floor(((lon + 180) / 360) * 2 ** z);
export const tileY = (lat: number, z = ROUTE_TILE_Z) =>
  Math.floor(((180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360) * 2 ** z);
const tileLon = (x: number) => (x / 2 ** ROUTE_TILE_Z) * 360 - 180;
const tileLat = (y: number) => (360 / Math.PI) * Math.atan(Math.exp(((180 - (y / 2 ** ROUTE_TILE_Z) * 360) * Math.PI) / 180)) - 90;

export const inBusArea = (x: number, y: number) =>
  x >= tileX(BUS_AREA.west) && x <= tileX(BUS_AREA.east) && y >= tileY(BUS_AREA.north) && y <= tileY(BUS_AREA.south);

// The parts of each route within a tile (and its margin). A path that leaves and comes back gives two pieces.
export function clipToTile(lines: Iterable<BusLine>, x: number, y: number): BusLine[] {
  const north = tileLat(y);
  const south = tileLat(y + 1);
  const my = ROUTE_TILE_MARGIN_M / M_PER_DEG;
  const mx = my / Math.cos((north * Math.PI) / 180);
  const w = tileLon(x) - mx;
  const e = tileLon(x + 1) + mx;
  const s = south - my;
  const n = north + my;
  const out: BusLine[] = [];
  for (const line of lines) {
    const paths: number[][] = [];
    for (const p of line.paths) {
      let cur: number[] | null = null;
      for (let i = 0; i + 3 < p.length; i += 2) {
        // A segment whose box touches the tile's is kept.
        const hit =
          Math.max(p[i], p[i + 2]) >= w && Math.min(p[i], p[i + 2]) <= e && Math.max(p[i + 1], p[i + 3]) >= s && Math.min(p[i + 1], p[i + 3]) <= n;
        if (!hit) {
          cur = null;
          continue;
        }
        if (!cur) paths.push((cur = [p[i], p[i + 1]]));
        cur.push(p[i + 2], p[i + 3]);
      }
    }
    if (!paths.length) continue;
    const stops: number[] = [];
    for (let i = 0; i + 1 < line.stops.length; i += 2) {
      const lon = line.stops[i];
      const lat = line.stops[i + 1];
      if (lon >= w && lon <= e && lat >= s && lat <= n) stops.push(lon, lat);
    }
    out.push({ id: line.id, paths, stops });
  }
  return out;
}
