import "server-only";
import { TFL, tflUrl } from "./feeds";
import { toTrains, type Train } from "./trainsParse";

export type TrainsSnapshot = { fetchedAt: string; trains: Train[] };
// Per train: the station it is heading for, and the one it was heading for before that.
export type Sighting = { next: string; previous?: string };
export type TrainsResult = { snapshot: TrainsSnapshot | null; error: string | null };

type State = {
  snapshot: TrainsSnapshot | null;
  lastError: string | null;
  failedAt: number;
  sightings?: Map<string, Sighting>;
};

const G = globalThis as unknown as { __trainsState?: State; __trainsInflight?: Promise<void> };

async function fetchMode(mode: string): Promise<unknown[]> {
  const res = await fetch(tflUrl(`/Mode/${mode}/Arrivals?count=-1`), {
    signal: AbortSignal.timeout(TFL.timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`TfL returned ${res.status} for ${mode}`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error(`TfL returned an unexpected shape for ${mode}`);
  return body;
}

async function refresh(state: State) {
  try {
    const rows = (await Promise.all(TFL.modes.map(fetchMode))).flat();
    const now = Date.now();
    const trains = toTrains(rows, now);
    const sightings = new Map<string, Sighting>();
    for (const t of trains) {
      const key = `${t.lineId}|${t.id}`;
      const next = t.stops[0]?.id;
      const old = state.sightings?.get(key);
      if (next) sightings.set(key, old && old.next === next ? old : { next, previous: old?.next });
    }
    state.sightings = sightings;
    state.snapshot = { fetchedAt: new Date(now).toISOString(), trains };
    state.lastError = null;
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
    state.failedAt = Date.now();
  }
}

// Every visitor reads this. TfL is called only when the cache is older than the TTL,
// and concurrent requests share one in-flight call.
export async function getTrains(): Promise<TrainsResult> {
  const state = (G.__trainsState ??= { snapshot: null, lastError: null, failedAt: 0 });
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  const coolingDown = Date.now() - state.failedAt < TFL.retryAfterFailMs;
  if (age >= TFL.cacheTtlMs && !coolingDown) {
    G.__trainsInflight ??= refresh(state).finally(() => {
      G.__trainsInflight = undefined;
    });
    await G.__trainsInflight;
  }
  return { snapshot: state.snapshot, error: state.lastError };
}

export function sightings(): Map<string, Sighting> {
  return G.__trainsState?.sightings ?? new Map();
}
