import { connection } from "next/server";
import { placeNationalTrain, timing, type PlacedNationalTrain } from "@/lib/nationalTrainPlaces";
import { getNationalTrains } from "@/lib/nationalTrains";
import type { LonLat } from "@/lib/rail/position";
import { distancesAlong, type Leg } from "@/lib/trainMotion";
import { trackBetween } from "@/lib/trainTracks";

export type MovingNationalTrain = Omit<PlacedNationalTrain, "leg"> & {
  leg: { path: string; state: Leg["state"]; runSec: number } | null; // null: direction unknown
  dueSec: number; // for a moving train, seconds until it reaches the next station
};

// Where each National Rail train is drawn, worked out from what the one feed connection has
// collected.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { trains, stations, links, error } = await getNationalTrains();
  if (!stations.size) {
    return Response.json({ error: "location list missing (.cache/corpus.xml.gz)" }, { status: 503 });
  }
  if (!trains.length) {
    return Response.json({ error: error ?? "no reports yet" }, { status: 503 });
  }
  const now = Date.now();
  const paths: Record<string, LonLat[]> = {}; // each stretch of track once, however many trains are on it
  const placed = trains.flatMap((t): MovingNationalTrain[] => {
    const train = placeNationalTrain(t, stations, links, now);
    if (!train) return [];
    const { leg, ...rest } = train;
    if (!leg) return [{ ...rest, leg: null, dueSec: 0 }];
    const key = `nr|${leg.from.name}|${leg.to.name}`;
    const coords = (paths[key] ??= trackBetween(key, leg.from, leg.to, false));
    const { runSec, dueSec } = timing(leg, distancesAlong(coords).at(-1)!, now);
    return [{ ...rest, leg: { path: key, state: leg.state, runSec }, dueSec }];
  });
  const ageSec = Math.max(0, Math.round((now - trains.reduce((max, t) => Math.max(max, t.reportedAt), 0)) / 1000));
  return Response.json(
    { ageSec, trains: placed, paths, unplaced: trains.length - placed.length, error },
    { headers: { "Cache-Control": "no-store" } },
  );
}
