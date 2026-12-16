// Where a train is on its track path at a given time. Pure, so the browser can run it every frame.

export type LonLat = [number, number];

export type TrainPath = {
  coords: LonLat[];
  /** Metres from the start of the path to each coordinate. */
  dist: number[];
  /** [time in ms since the epoch, metres along the path], in time order. */
  keys: [number, number][];
};

export function metres(a: LonLat, b: LonLat): number {
  const k = Math.cos(((a[1] + b[1]) * Math.PI) / 360);
  return Math.hypot((b[0] - a[0]) * k, b[1] - a[1]) * 111_195;
}

/** Compass bearing from a to b, degrees clockwise from north. */
export function bearing(a: LonLat, b: LonLat): number {
  const k = Math.cos(((a[1] + b[1]) * Math.PI) / 360);
  return ((Math.atan2((b[0] - a[0]) * k, b[1] - a[1]) * 180) / Math.PI + 360) % 360;
}

// Index of the last item whose value is <= x, given ascending values.
function floorIndex<T>(items: T[], x: number, value: (item: T) => number): number {
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (value(items[mid]) <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Position at time t, moving at a steady speed between timed stops. Null before the first stop
 * and after the last: we do not know where the train is then. For carriages, `behind` is how
 * many metres back along the track from the front, so each one bends round the curve in turn.
 */
export function positionAt(path: TrainPath, t: number, behind = 0): { at: LonLat; bearing: number } | null {
  const { coords, dist, keys } = path;
  // Written this way round so that a time that is not a number is refused too.
  if (!keys.length || coords.length < 2 || !(t >= keys[0][0] && t <= keys[keys.length - 1][0])) return null;
  const k = floorIndex(keys, t, (key) => key[0]);
  const [t0, d0] = keys[k];
  const [t1, d1] = keys[Math.min(k + 1, keys.length - 1)];
  const front = t1 > t0 ? d0 + ((d1 - d0) * (t - t0)) / (t1 - t0) : d1;
  const d = Math.max(0, front - behind);
  const i = Math.min(floorIndex(dist, d, (x) => x), coords.length - 2);
  const span = dist[i + 1] - dist[i];
  const f = span > 0 ? Math.min(1, Math.max(0, (d - dist[i]) / span)) : 0;
  const [a, b] = [coords[i], coords[i + 1]];
  return { at: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], bearing: bearing(a, b) };
}
