import { connection } from "next/server";
import { getRoadIncidents } from "@/lib/trafficReal";

// Real road disruptions and corridor status (TfL, London) that shape the simulated traffic.
// Reads the shared server cache; never calls TfL once per visitor.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { snapshot, error } = await getRoadIncidents();
  if (error) console.warn(`[traffic-real] ${error}`);
  if (!snapshot) return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  return Response.json(
    { ...snapshot, ageSec: Math.round((Date.now() - Date.parse(snapshot.fetchedAt)) / 1000), error },
    { headers: { "Cache-Control": "no-store" } },
  );
}
