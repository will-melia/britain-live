import "server-only";
import { metres, type LonLat } from "./rail/position.ts";
import { railNetwork } from "./rail/network.ts";

// The track between two neighbouring stations, from the bundled OpenStreetMap network. Where
// that cannot find a believable way, a straight line. Kept, as track does not move.
// `code` (a three-letter station code) finds a station more surely than its name, where known.
type Place = { name: string; lat: number; lon: number; code?: string };

const G = globalThis as unknown as { __trainTracks?: Map<string, LonLat[]> };

const END_METRES = 500; // the track must start and end this close to TfL's station points

function find(from: Place, to: Place, metro: boolean): LonLat[] {
  const a: LonLat = [from.lon, from.lat];
  const b: LonLat = [to.lon, to.lat];
  const { path, skipped } = railNetwork().trainPath(
    [{ station: from.code || from.name, time: 0 }, { station: to.code || to.name, time: 1 }],
    { metro },
  );
  const { coords, dist } = path;
  const believable =
    !skipped.length &&
    coords.length > 1 &&
    metres(coords[0], a) < END_METRES &&
    metres(coords[coords.length - 1], b) < END_METRES &&
    dist[dist.length - 1] < 1.6 * metres(a, b) + 400; // longer means it went round the houses
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  return believable ? coords.map(([x, y]) => [round(x), round(y)]) : [a, b];
}

export function trackBetween(key: string, from: Place, to: Place, metro: boolean): LonLat[] {
  const cache = (G.__trainTracks ??= new Map());
  let coords = cache.get(key);
  if (!coords) cache.set(key, (coords = find(from, to, metro)));
  return coords;
}
