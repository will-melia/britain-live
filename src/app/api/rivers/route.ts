import { connection } from "next/server";
import { getRivers } from "@/lib/floods";

// Reads the shared server cache; never calls the Environment Agency once per visitor.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { snapshot, stale, error } = await getRivers();
  if (!snapshot) {
    return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  }
  return Response.json(
    { ...snapshot, ageSec: Math.round((Date.now() - Date.parse(snapshot.fetchedAt)) / 1000), stale, error },
    { headers: { "Cache-Control": "no-store" } },
  );
}
