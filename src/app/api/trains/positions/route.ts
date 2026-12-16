import { connection } from "next/server";
import { metres, type LonLat } from "@/lib/rail/position";
import { getLineRoutes } from "@/lib/tflRoutes";
import { legOf, legTimes, runSeconds, type Leg } from "@/lib/trainMotion";
import { placeTrain, type PlacedTrain } from "@/lib/trainPlaces";
import { getTrains, sightings } from "@/lib/trains";
import { trackBetween } from "@/lib/trainTracks";

export type MovingTrain = PlacedTrain & {
  leg: (Pick<Leg, "state"> & { path: string; runSec: number }) | null; // null: direction unknown
};

const METRO_MODES = ["tube", "tram"];

const length = (coords: LonLat[]) => coords.slice(1).reduce((sum, p, i) => sum + metres(coords[i], p), 0);

// Where each London train is drawn, worked out from the shared server cache.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { snapshot, error } = await getTrains();
  if (!snapshot) return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  const routes = await getLineRoutes([...new Set(snapshot.trains.map((t) => t.lineId))].sort());
  const now = Date.now();
  const seen = sightings();
  const times = legTimes(snapshot.trains);
  const paths: Record<string, LonLat[]> = {}; // each stretch of track once, however many trains are on it
  const trains = snapshot.trains.flatMap((t): MovingTrain[] => {
    const route = routes.get(t.lineId);
    const placed = route && placeTrain(t, t.lineId, route, now, seen.get(`${t.lineId}|${t.id}`)?.previous);
    if (!placed) return [];
    const leg = legOf(placed);
    if (!leg) return [{ ...placed, leg: null }];
    const key = `${t.lineId}|${leg.from}|${leg.to}`;
    const coords = (paths[key] ??= trackBetween(
      key,
      route.stops[leg.from],
      route.stops[leg.to],
      METRO_MODES.includes(t.mode),
    ));
    return [{ ...placed, leg: { state: leg.state, path: key, runSec: runSeconds(times.get(key), length(coords)) } }];
  });
  const ageSec = Math.round((now - Date.parse(snapshot.fetchedAt)) / 1000);
  return Response.json({ ageSec, trains, paths, error }, { headers: { "Cache-Control": "no-store" } });
}
