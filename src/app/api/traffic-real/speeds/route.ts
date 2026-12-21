import { connection } from "next/server";
import { getSpeeds } from "@/lib/trafficReal";

// A typical week of measured speed and flow on the strategic road network (National Highways WebTRIS, not live).
// Reads the shared server cache; never calls WebTRIS once per visitor.
export async function GET() {
  await connection();
  const { snapshot, error } = await getSpeeds();
  if (error) console.warn(`[traffic-real] ${error}`);
  if (!snapshot) return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  return Response.json(
    { ...snapshot, error },
    { headers: { "Cache-Control": "public, max-age=3600" } },
  );
}
