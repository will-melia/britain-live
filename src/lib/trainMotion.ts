// How far along the track each London train is. TfL gives only when it is due at the next
// station, so the place between stations is an estimate. Pure: used by the server and, every
// second, by the browser.
import type { PlacedTrain } from "./trainPlaces";
import { bearing, metres, positionAt, type LonLat, type TrainPath } from "./rail/position.ts";
import type { Train } from "./trainsParse";

/** The stretch a train is on. It waits at the "start" or "end" of it, or is "moving" along it. */
export type Leg = { from: string; to: string; state: "start" | "moving" | "end" };

export function legOf(t: PlacedTrain): Leg | null {
  if (t.currentId) {
    if (t.nextId) return { from: t.currentId, to: t.nextId, state: "start" };
    return t.previousId ? { from: t.previousId, to: t.currentId, state: "end" } : null;
  }
  if (t.previousId && t.nextId) return { from: t.previousId, to: t.nextId, state: "moving" };
  // Where it came from is not known: it waits at the next station, pointing onwards.
  return t.nextId && t.afterNextId ? { from: t.nextId, to: t.afterNextId, state: "start" } : null;
}

const DWELL_SEC = 20; // arrival to arrival includes the stop at the first station
const MIN_RUN_SEC = 40;
const TYPICAL_METRES_PER_SEC = 9;

/**
 * Seconds from one station to the next, keyed "line|from|to": the middle of what TfL currently
 * predicts for every train due at both.
 */
export function legTimes(trains: Train[]): Map<string, number> {
  const seen = new Map<string, number[]>();
  for (const t of trains)
    for (let i = 1; i < t.stops.length; i++) {
      const [a, b] = [t.stops[i - 1], t.stops[i]];
      const key = `${t.lineId}|${a.id}|${b.id}`;
      const list = seen.get(key);
      if (list) list.push((b.at - a.at) / 1000);
      else seen.set(key, [(b.at - a.at) / 1000]);
    }
  return new Map([...seen].map(([key, list]) => [key, list.sort((x, y) => x - y)[list.length >> 1]]));
}

export const runSeconds = (predicted: number | undefined, length: number) =>
  Math.max(MIN_RUN_SEC, predicted === undefined ? length / TYPICAL_METRES_PER_SEC : predicted - DWELL_SEC);

// A train between stations is never drawn right on either of them.
export const fractionRun = (arriveInSec: number, runSec: number) =>
  Math.min(0.95, Math.max(0.05, 1 - arriveInSec / runSec));

const HEADING_METRES = 60; // look this far along the track, so a kink at a platform does not decide

// Each line's distances are worked out once: hundreds of trains are moved several times a second.
const distances = new WeakMap<LonLat[], number[]>();

export function distancesAlong(coords: LonLat[]): number[] {
  let dist = distances.get(coords);
  if (!dist) {
    dist = [0];
    for (let i = 1; i < coords.length; i++) dist.push(dist[i - 1] + metres(coords[i - 1], coords[i]));
    distances.set(coords, dist);
  }
  return dist;
}

/** The point a fraction of the way along a line of coordinates, and which way it runs there. */
export function alongTrack(coords: LonLat[], fraction: number): { at: LonLat; bearing: number } {
  const dist = distancesAlong(coords);
  const length = dist[dist.length - 1];
  const path: TrainPath = { coords, dist, keys: [[0, 0], [1, length]] };
  const point = (d: number) => positionAt(path, length ? Math.min(1, Math.max(0, d / length)) : 0)!.at;
  const d = fraction * length;
  return { at: point(d), bearing: bearing(point(d - HEADING_METRES / 2), point(d + HEADING_METRES / 2)) };
}

/** How far along each train was last drawn, by train. */
export type Furthest = Map<string, { path: string; fraction: number }>;

export const TRAIN_TICK_MS = 250; // trains are moved on four times a second

/**
 * Where a train on a stretch of track is now, `elapsed` seconds after `dueSec` was worked out.
 * `furthest` stops a revised prediction backing one up.
 */
export function moveOnLeg(
  key: string,
  leg: { path: string; state: Leg["state"]; runSec: number },
  coords: LonLat[],
  dueSec: number,
  elapsed: number,
  furthest: Furthest,
): { at: LonLat; bearing: number; fraction: number } {
  let fraction = leg.state === "end" ? 1 : 0;
  if (leg.state === "moving") {
    const before = furthest.get(key);
    fraction = fractionRun(dueSec - elapsed, leg.runSec);
    if (before?.path === leg.path) fraction = Math.max(fraction, before.fraction);
    furthest.set(key, { path: leg.path, fraction });
  }
  return { ...alongTrack(coords, fraction), fraction };
}
