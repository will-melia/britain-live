import { connection } from "next/server";
import { getNationalTrains } from "@/lib/nationalTrains";
import { formatNationalTrains } from "@/lib/nationalTrainsParse";

// The page calls this once when it opens, to print the trains in the browser console.
// Reads what the server's one feed connection has collected.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { trains, places, error } = await getNationalTrains();
  if (error) console.warn(`[national rail] ${error}`);
  if (trains.length === 0) {
    return Response.json({ error: error ?? "no reports yet, refresh in a few seconds" }, { status: 503 });
  }
  const text = formatNationalTrains(trains, places, Date.now());
  console.log(`[national rail] sent ${trains.length} trains to a page`);
  return Response.json({ count: trains.length, text }, { headers: { "Cache-Control": "no-store" } });
}
