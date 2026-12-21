// Bus stops for the simulated buses: kept by position as map tiles arrive, then tied to the road each one is on.
// The stops come from the OpenMapTiles poi layer the map already loads (class "bus", subclass "bus_stop": a
// point per stop post, with its name), so this adds no upstream calls. Pure code, so it can be tested.

import type { Road } from "./trafficNetwork.ts";

export type BusStopPoint = { x: number; y: number; name?: string }; // Mercator
export type StopRect = { x0: number; y0: number; x1: number; y1: number };

// A stop tied to a road, for one direction of travel. s is metres from the start of the road to the post.
export type RoadStop = {
  id: number; // the same stop has the same id every time it is bound, whichever copy of the road it lands on
  s: number;
  dir: 1 | -1; // the way of travel the stop serves
  x: number; // where the post is drawn: just beyond the road's drawn edge, on the side the stop is on
  y: number;
  side: 1 | -1; // which side of the road's heading the post is: 1 left, -1 right
  fx: number; // the road's heading there (unit, x east, y south)
  fy: number;
  name?: string;
  lines?: string[]; // route numbers that call here, when a feed says (TfL, London)
};

const BUCKET_Z = 16;
const ID_SCALE = 2 ** 24;
export const stopId = (x: number, y: number) => Math.round(x * ID_SCALE) * ID_SCALE + Math.round(y * ID_SCALE);
const bucket = (ix: number, iy: number) => ix * 1048576 + iy;

export class BusStopIndex {
  private buckets = new Map<number, (BusStopPoint & { id: number })[]>();
  private ids = new Set<number>();
  private tiles = new Set<string>();

  // Adds a map tile's stops. A tile already added is left alone, and so is a stop already known.
  addTile(tile: string, stops: BusStopPoint[]): boolean {
    if (this.tiles.has(tile)) return false;
    this.tiles.add(tile);
    const n = 2 ** BUCKET_Z;
    for (const p of stops) {
      const id = stopId(p.x, p.y);
      if (this.ids.has(id)) continue;
      this.ids.add(id);
      const k = bucket(Math.floor(p.x * n), Math.floor(p.y * n));
      const list = this.buckets.get(k);
      if (list) list.push({ ...p, id });
      else this.buckets.set(k, [{ ...p, id }]);
    }
    return true;
  }

  hasTile(tile: string) {
    return this.tiles.has(tile);
  }

  get size() {
    return this.ids.size;
  }

  clear() {
    this.buckets.clear();
    this.ids.clear();
    this.tiles.clear();
  }

  inRect(r: StopRect): (BusStopPoint & { id: number })[] {
    const n = 2 ** BUCKET_Z;
    const out: (BusStopPoint & { id: number })[] = [];
    for (let ix = Math.floor(r.x0 * n); ix <= Math.floor(r.x1 * n); ix++)
      for (let iy = Math.floor(r.y0 * n); iy <= Math.floor(r.y1 * n); iy++)
        for (const p of this.buckets.get(bucket(ix, iy)) ?? []) if (p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1) out.push(p);
    return out;
  }
}

const BIND_M = 16; // a stop post this near a road line is on that road
const CENTRE_M = 1.2; // a post this near the line serves both ways
const MIN_START_M = 4; // a bus does not stop on the first and last stretch: that is the junction
const MIN_END_M = 20;
const SAME_DIR_M = 25; // two stops of one direction closer than this are one (the pair of posts at a bus bay)
const POST_GAP_M = 0.8; // the post is drawn this far outside the road's drawn edge

// Ties each stop to the nearest road within BIND_M (never a motorway) and the direction it serves: the one it is
// on the left of, or the road's own on a one-way road. Sets road.stops, ordered by s. Roads of other tiles are not
// searched, so a stop is bound by the cell its post is in or the one beside it, to whatever road is there.
export function bindStops(roads: Road[], stops: (BusStopPoint & { id: number })[]) {
  for (const r of roads) r.stops = undefined;
  for (const stop of stops) {
    let best: { road: Road; d: number; s: number; lat: number; hx: number; hy: number; qx: number; qy: number } | null = null;
    for (const road of roads) {
      if (road.cls === "motorway") continue;
      const reach = BIND_M * road.perM;
      const [x0, y0, x1, y1] = road.box;
      if (stop.x < x0 - reach || stop.x > x1 + reach || stop.y < y0 - reach || stop.y > y1 + reach) continue;
      for (let i = 0; i + 1 < road.xs.length; i++) {
        const dx = road.xs[i + 1] - road.xs[i];
        const dy = road.ys[i + 1] - road.ys[i];
        const l2 = dx * dx + dy * dy;
        if (!l2) continue;
        const u = Math.min(1, Math.max(0, ((stop.x - road.xs[i]) * dx + (stop.y - road.ys[i]) * dy) / l2));
        const qx = road.xs[i] + dx * u;
        const qy = road.ys[i] + dy * u;
        let d = Math.hypot(stop.x - qx, stop.y - qy) / road.perM;
        if (d > BIND_M) continue;
        if (road.cls === "service") d += 4; // a stop between a service road and a street is on the street
        if (best && d >= best.d) continue;
        const len = Math.sqrt(l2);
        const hx = dx / len;
        const hy = dy / len;
        // Left of the heading (hx, hy), in x-east, y-south space, is (hy, -hx).
        const lat = ((stop.x - qx) * hy - (stop.y - qy) * hx) / road.perM;
        best = { road, d, s: road.cum[i] + u * (road.cum[i + 1] - road.cum[i]), lat, hx, hy, qx, qy };
      }
    }
    if (!best) continue;
    const { road, s, lat, hx, hy, qx, qy } = best;
    const dirs: (1 | -1)[] = road.oneway !== 0 ? [road.oneway] : Math.abs(lat) < CENTRE_M ? [1, -1] : [lat > 0 ? 1 : -1];
    const edge = (road.oneway !== 0 ? road.drawWidth : road.width) / 2 + POST_GAP_M;
    const side = lat >= 0 ? 1 : -1;
    const out = Math.min(edge + 3, Math.max(edge, Math.abs(lat)));
    const px = qx + hy * side * out * road.perM;
    const py = qy - hx * side * out * road.perM;
    for (const dir of dirs) {
      const toEnd = dir === 1 ? road.length - s : s;
      const fromStart = dir === 1 ? s : road.length - s;
      if (toEnd < MIN_END_M || fromStart < MIN_START_M) continue;
      const list = (road.stops ??= []);
      if (list.some((o) => o.dir === dir && Math.abs(o.s - s) < SAME_DIR_M)) continue;
      list.push({ id: stop.id * 2 + (dir === 1 ? 0 : 1), s, dir, side, x: px, y: py, fx: hx, fy: hy, name: stop.name });
    }
  }
  for (const r of roads) r.stops?.sort((a, b) => a.s - b.s);
}
