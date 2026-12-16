import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { ENV_AGENCY } from "./feeds";
import {
  type AreaPoints,
  type Flood,
  type RiverLevel,
  type Station,
  joinLevels,
  parseAreas,
  parseFloods,
  parseStations,
  withTrend,
} from "./floodsParse";

export type RiversSnapshot = { fetchedAt: string; floods: Flood[]; levels: RiverLevel[] };
export type RiversResult = { snapshot: RiversSnapshot | null; stale: boolean; error: string | null };

type State = {
  snapshot: RiversSnapshot | null;
  reference: { fetchedAt: number; areas: AreaPoints; stations: Station[] } | null;
  lastError: string | null;
  failures: number;
  retryAt: number;
};

const STATE_FILE = path.join(process.cwd(), ".cache", "rivers-state.json");
// After an error wait 2 minutes, doubling up to 30, or longer if the server sends Retry-After.
const BACKOFF_MIN_MS = 2 * 60_000;
const BACKOFF_MAX_MS = 30 * 60_000;

class UpstreamError extends Error {
  retryAfterMs: number;
  constructor(status: number, retryAfterMs: number) {
    super(`Environment Agency returned ${status}`);
    this.retryAfterMs = retryAfterMs;
  }
}

const G = globalThis as unknown as { __riversState?: State; __riversInflight?: Promise<void> };

async function loadState(): Promise<State> {
  if (G.__riversState) return G.__riversState;
  let state: State = { snapshot: null, reference: null, lastError: null, failures: 0, retryAt: 0 };
  try {
    state = { ...state, ...JSON.parse(await readFile(STATE_FILE, "utf8")) };
  } catch {
    // No file yet, or unreadable: start fresh.
  }
  G.__riversState = state;
  return state;
}

async function saveState(state: State) {
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state));
  await rename(tmp, STATE_FILE);
}

async function getItems(query: string): Promise<Record<string, unknown>[]> {
  const res = await fetch(`${ENV_AGENCY.baseUrl}${query}`, {
    signal: AbortSignal.timeout(ENV_AGENCY.timeoutMs),
    cache: "no-store",
    headers: { "User-Agent": "britain-live" },
  });
  if (!res.ok) throw new UpstreamError(res.status, Number(res.headers.get("retry-after") ?? 0) * 1000 || 0);
  const body = (await res.json()) as { items?: unknown };
  if (!Array.isArray(body.items)) throw new Error("Environment Agency returned an unexpected shape");
  return body.items as Record<string, unknown>[];
}

async function fetchUpstream(state: State) {
  // A cache saved before typical ranges were kept is refetched at once.
  const outdated = state.reference?.stations[0]?.typicalLow === undefined;
  if (!state.reference || outdated || Date.now() - state.reference.fetchedAt >= ENV_AGENCY.referenceTtlMs) {
    const [areas, stations] = await Promise.all([
      getItems("/id/floodAreas?_limit=10000"),
      getItems("/id/stations?parameter=level&_view=full&_limit=10000"), // full view carries typical ranges
    ]);
    state.reference = { fetchedAt: Date.now(), areas: parseAreas(areas), stations: parseStations(stations) };
  }
  const [floods, readings] = await Promise.all([
    getItems("/id/floods"),
    getItems("/data/readings?latest&parameter=level"),
  ]);
  state.snapshot = {
    fetchedAt: new Date().toISOString(),
    floods: parseFloods(floods, state.reference.areas),
    levels: withTrend(
      state.snapshot?.levels ?? [],
      joinLevels(state.reference.stations, readings, Date.now(), ENV_AGENCY.maxReadingAgeMs),
    ),
  };
  state.lastError = null;
}

async function refresh() {
  const state = await loadState();
  try {
    await fetchUpstream(state);
    state.failures = 0;
    state.retryAt = 0;
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
    const backoff = Math.min(BACKOFF_MIN_MS * 2 ** state.failures, BACKOFF_MAX_MS);
    state.failures += 1;
    state.retryAt = Date.now() + Math.max(backoff, e instanceof UpstreamError ? e.retryAfterMs : 0);
  } finally {
    await saveState(state);
  }
}

// Every visitor reads this. Upstream is called only when the cache is older than the TTL,
// and concurrent requests share one in-flight call.
export async function getRivers(): Promise<RiversResult> {
  const state = await loadState();
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  const coolingDown = Date.now() < state.retryAt;
  if (age >= ENV_AGENCY.cacheTtlMs && !coolingDown) {
    G.__riversInflight ??= refresh().finally(() => {
      G.__riversInflight = undefined;
    });
    await G.__riversInflight;
  }
  const fresh = state.snapshot !== null && Date.now() - Date.parse(state.snapshot.fetchedAt) < ENV_AGENCY.cacheTtlMs * 2;
  return { snapshot: state.snapshot, stale: !fresh, error: state.lastError };
}
