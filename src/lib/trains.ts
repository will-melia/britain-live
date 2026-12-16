import "server-only";
import { TFL } from "./feeds";
import { toTrains, type Train } from "./trainsParse";

export type TrainsSnapshot = { fetchedAt: string; trains: Train[] };
export type TrainsResult = { snapshot: TrainsSnapshot | null; error: string | null };

type State = { snapshot: TrainsSnapshot | null; lastError: string | null; failedAt: number };

const G = globalThis as unknown as { __trainsState?: State; __trainsInflight?: Promise<void> };

async function fetchMode(mode: string): Promise<unknown[]> {
  const res = await fetch(`${TFL.baseUrl}/Mode/${mode}/Arrivals?count=-1`, {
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
    state.snapshot = { fetchedAt: new Date(now).toISOString(), trains: toTrains(rows, now) };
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
