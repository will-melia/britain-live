import { connection } from "next/server";
import { busRoutesTile } from "@/lib/busRouteStore";

// London bus routes through one map tile (zoom 13: ?x=4093&y=2724), from the server's saved copy. Never calls TfL
// once per request: a single background job fills the copy (see busRouteStore.ts). Part filled is still useful.
export async function GET(request: Request) {
  await connection(); // opt out of prerendering
  const params = new URL(request.url).searchParams;
  const x = Number(params.get("x") ?? NaN);
  const y = Number(params.get("y") ?? NaN);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= 8192 || y >= 8192)
    return Response.json({ error: "x and y must be zoom 13 tile numbers" }, { status: 400 });
  const tile = await busRoutesTile(x, y);
  return Response.json(tile, { headers: { "Cache-Control": tile.complete ? "public, max-age=86400" : "no-store" } });
}
