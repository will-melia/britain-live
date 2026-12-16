// Which 3D train stands for which service, and where each of its carriages sits on the track.
// Pure, so node --test can load it.
import { distancesAlong } from "./trainMotion.ts";
import { bearing, type LonLat } from "./rail/position.ts";
import type { TrainKind } from "./nationalTrainPlaces";

export type TrainModel = "bullet" | "city" | "square" | "tram";

// Underground trains are not here: they keep their icons.
const TFL_MODELS: Record<string, TrainModel> = { overground: "square", "elizabeth-line": "city", tram: "tram" };
export const tflModel = (mode: string): TrainModel | null => TFL_MODELS[mode] ?? null;

// A headcode starting with 1 is an express passenger train. Freight and empty trains have no
// model of their own, so they use the square one, tinted to the colour of their arrows.
export function nationalModel(kind: TrainKind, headcode: string): TrainModel {
  if (kind !== "passenger") return "square";
  return headcode.startsWith("1") ? "bullet" : "city";
}

/** The point `d` metres along the track. Past either end it carries straight on. */
export function pointOnTrack(coords: LonLat[], d: number): LonLat {
  const dist = distancesAlong(coords);
  let i = 1;
  while (i < coords.length - 1 && dist[i] < d) i++;
  const span = dist[i] - dist[i - 1];
  const f = span > 0 ? (d - dist[i - 1]) / span : 0;
  const [a, b] = [coords[i - 1], coords[i]];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/**
 * Where one carriage is: its middle is `d` metres along the track, and it points from its back
 * wheels to its front ones, so that a long train bends round a curve.
 */
export function carriagePose(coords: LonLat[], d: number, lengthM: number): { at: LonLat; bearing: number } {
  const back = pointOnTrack(coords, d - lengthM * 0.35);
  const front = pointOnTrack(coords, d + lengthM * 0.35);
  return { at: pointOnTrack(coords, d), bearing: bearing(back, front) };
}
