import { connection } from "next/server";
import { getShips } from "@/lib/ships";

// Reads the shared server cache; never calls Open Waters once per visitor.
// Ship positions come partly from AISHub, whose terms allow credited map displays but not passing
// raw positions on to others. So only this site's own page may read this route: a browser sends
// "Sec-Fetch-Site: same-origin" for it, and a cross-site page or an outside script does not.
export async function GET(request: Request) {
  if (request.headers.get("sec-fetch-site") !== "same-origin") {
    return Response.json({ error: "Ship positions are only served to the Britain Live map." }, { status: 403 });
  }
  await connection(); // opt out of prerendering, this is live data
  const { snapshot, stale, error } = await getShips();
  if (!snapshot) {
    return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  }
  return Response.json(
    { ...snapshot, ageSec: Math.round((Date.now() - Date.parse(snapshot.fetchedAt)) / 1000), stale, error },
    { headers: { "Cache-Control": "no-store" } },
  );
}
