import { connection } from "next/server";
import { getTrains } from "@/lib/trains";
import { formatTrains } from "@/lib/trainsParse";

// The page calls this once when it opens. The train list is printed in the server terminal and
// sent back so the browser console can print it too.
// Reads the shared server cache; never calls TfL once per visitor.
export async function GET() {
  await connection(); // opt out of prerendering, this is live data
  const { snapshot, error } = await getTrains();
  if (error) console.warn(`[trains] ${error}`);
  if (!snapshot) {
    return Response.json({ error: error ?? "no data yet" }, { status: 503 });
  }
  const text = formatTrains(snapshot.trains, snapshot.fetchedAt, Date.now());
  console.log(text);
  return Response.json(
    { fetchedAt: snapshot.fetchedAt, count: snapshot.trains.length, text },
    { headers: { "Cache-Control": "no-store" } },
  );
}
