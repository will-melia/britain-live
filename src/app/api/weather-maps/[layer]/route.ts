import { connection } from "next/server";
import { isPictureName, readLayerPng } from "@/lib/weatherMaps";

// The cached picture for one layer. A file read, never an upstream call.
export async function GET(_req: Request, { params }: { params: Promise<{ layer: string }> }) {
  await connection();
  const { layer } = await params;
  if (!isPictureName(layer)) {
    return Response.json({ error: "unknown layer" }, { status: 404 });
  }
  const bytes = await readLayerPng(layer);
  if (!bytes) return Response.json({ error: "no picture cached yet" }, { status: 404 });
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/png",
      // The URL carries the valid time and download time (?v=), so a new picture is a new URL.
      "Cache-Control": "public, max-age=86400, immutable",
    },
  });
}
