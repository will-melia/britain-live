import "server-only";
import { TFL, tflUrl } from "./feeds";
import type { LineRoute } from "./trainPlaces";

// Station order and coordinates for each line. Reference data: one call per line per day.
type Entry = { route?: LineRoute; fetchedAt: number; failedAt: number; inflight?: Promise<void> };
const G = globalThis as unknown as { __tflRoutes?: Map<string, Entry> };

type Sequence = {
  stopPointSequences?: { stopPoint: { id: string; name: string; lat: number; lon: number }[] }[];
  orderedLineRoutes?: { naptanIds: string[] }[];
};

async function fetchRoute(lineId: string): Promise<LineRoute> {
  const res = await fetch(tflUrl(`/Line/${encodeURIComponent(lineId)}/Route/Sequence/all`), {
    signal: AbortSignal.timeout(TFL.timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`TfL returned ${res.status} for the ${lineId} route`);
  const body = (await res.json()) as Sequence;
  const stops: LineRoute["stops"] = {};
  for (const sequence of body.stopPointSequences ?? [])
    for (const { id, name, lat, lon } of sequence.stopPoint) stops[id] = { name, lat, lon };
  const routes = (body.orderedLineRoutes ?? []).map((r) => r.naptanIds);
  if (!routes.length) throw new Error(`TfL sent no route for ${lineId}`);
  return { stops, routes };
}

export async function getLineRoutes(lineIds: string[]): Promise<Map<string, LineRoute>> {
  const cache = (G.__tflRoutes ??= new Map());
  await Promise.all(
    lineIds.map((id) => {
      const entry = cache.get(id) ?? { fetchedAt: 0, failedAt: 0 };
      cache.set(id, entry);
      const now = Date.now();
      if (now - entry.fetchedAt < TFL.routeTtlMs || now - entry.failedAt < TFL.retryAfterFailMs) return entry.inflight;
      entry.inflight ??= fetchRoute(id)
        .then((route) => {
          entry.route = route;
          entry.fetchedAt = Date.now();
        })
        .catch((e) => {
          entry.failedAt = Date.now();
          console.warn(`[trains] ${e instanceof Error ? e.message : e}`);
        })
        .finally(() => {
          entry.inflight = undefined;
        });
      return entry.inflight;
    }),
  );
  return new Map(lineIds.flatMap((id) => (cache.get(id)?.route ? [[id, cache.get(id)!.route!] as const] : [])));
}
