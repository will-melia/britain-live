import { connection } from "next/server";
import { getWeather } from "@/lib/weather";

// Reads the shared server cache; never calls Open-Meteo once per visitor.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { snapshot, stale, error } = await getWeather();
  if (!snapshot) {
    return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  }
  return Response.json(
    { ...snapshot, ageSec: Math.round((Date.now() - Date.parse(snapshot.fetchedAt)) / 1000), stale, error },
    { headers: { "Cache-Control": "no-store" } },
  );
}
