import "server-only";
import { OPEN_WATERS } from "./feeds";
import { mergeShips, toShips, type Ship } from "./shipsParse";

export type ShipsSnapshot = { fetchedAt: string; ships: Ship[] };
export type ShipsResult = { snapshot: ShipsSnapshot | null; stale: boolean; error: string | null };

type State = { snapshot: ShipsSnapshot | null; lastError: string | null; retryAt: number };

const G = globalThis as unknown as { __shipsState?: State; __shipsInflight?: Promise<void> };

// Open Waters asks every server-side client to name its app, version and a contact URL or email
// (https://openwaters.io/terms/user-agent/). Set FEED_CONTACT in .env.local before going public.
const userAgent = () => `britain-live/0.1${process.env.FEED_CONTACT ? ` (${process.env.FEED_CONTACT})` : ""}`;

async function fetchBox(box: readonly number[], state: State): Promise<unknown[]> {
  const token = process.env.OPEN_WATERS_TOKEN;
  const res = await fetch(`${OPEN_WATERS.baseUrl}/v1/vessels?bbox=${box.join(",")}&max_age=30m`, {
    signal: AbortSignal.timeout(OPEN_WATERS.timeoutMs),
    cache: "no-store",
    headers: { "User-Agent": userAgent(), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) {
    const retryAfterMs = Number(res.headers.get("retry-after") ?? 0) * 1000 || 0;
    state.retryAt = Date.now() + retryAfterMs;
    throw new Error(`Open Waters returned ${res.status}`);
  }
  const body = (await res.json()) as { features?: unknown };
  if (!Array.isArray(body.features)) throw new Error("Open Waters returned an unexpected shape");
  return body.features;
}

async function refresh(state: State) {
  try {
    const boxes = process.env.OPEN_WATERS_TOKEN ? OPEN_WATERS.boxes : OPEN_WATERS.boxesAnonymous;
    const rows = (await Promise.all(boxes.map((box) => fetchBox(box, state)))).flat();
    const now = Date.now();
    const maxAge = OPEN_WATERS.maxPositionAgeMs;
    const ships = mergeShips(state.snapshot?.ships ?? [], toShips(rows, now, maxAge), now, maxAge);
    state.snapshot = { fetchedAt: new Date(now).toISOString(), ships };
    state.lastError = null;
    state.retryAt = 0;
    console.log(`[ships] ${state.snapshot.ships.length} ships from ${rows.length} records`);
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
    state.retryAt = Math.max(state.retryAt, Date.now() + OPEN_WATERS.retryAfterFailMs);
    console.warn(`[ships] ${state.lastError}`);
  }
}

// Every visitor reads this. Open Waters is called only when the cache is older than the TTL,
// and concurrent requests share one in-flight call.
export async function getShips(): Promise<ShipsResult> {
  const state = (G.__shipsState ??= { snapshot: null, lastError: null, retryAt: 0 });
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  if (age >= OPEN_WATERS.cacheTtlMs && Date.now() >= state.retryAt) {
    G.__shipsInflight ??= refresh(state).finally(() => {
      G.__shipsInflight = undefined;
    });
    await G.__shipsInflight;
  }
  const fresh = state.snapshot !== null && Date.now() - Date.parse(state.snapshot.fetchedAt) < OPEN_WATERS.cacheTtlMs * 3;
  return { snapshot: state.snapshot, stale: !fresh, error: state.lastError };
}
