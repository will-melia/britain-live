import { connection } from "next/server";
import { getWeatherMaps } from "@/lib/weatherMaps";

// Status of the weather map layers (valid times, ages, picture URLs). Reads the shared server
// cache; the Met Office buckets are called by the collector on its own schedule, not per visitor.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const status = await getWeatherMaps();
  return Response.json(status, { headers: { "Cache-Control": "no-store" } });
}
