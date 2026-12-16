import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { ADSB } from "./feeds";

export type Plane = {
  icao24: string;
  callsign: string | null;
  lat: number;
  lon: number;
  altM: number | null; // null when the feed gives no altitude
  onGround: boolean;
  speedMs: number | null;
  headingDeg: number | null;
  registration: string | null; // tail number, e.g. G-EUPT
  aircraftType: string | null; // ICAO type code, e.g. A320
  vertRateMs: number | null; // climb (+) or descent (-), metres per second
  posAgeSec: number | null; // how old the position was when adsb.lol answered
  category: string | null; // ADS-B emitter category; A7 is a rotorcraft
  squawk: string | null; // transponder code
};

export type PlanesSnapshot = {
  source: "adsb.lol";
  circle: keyof typeof ADSB.circles;
  fetchedAt: string; // ISO time of our upstream call
  count: number;
  planes: Plane[];
};

export type PlanesResult = {
  snapshot: PlanesSnapshot | null;
  stale: boolean;
  error: string | null;
};

type State = {
  snapshot: PlanesSnapshot | null;
  day: string; // UTC date the call counter belongs to
  calls: number;
  blockedUntil: number; // epoch ms, set from Retry-After on a 429
  lastError: string | null;
};

// The file survives server restarts, so restarts cannot burn the daily quota.
const STATE_FILE = path.join(process.cwd(), ".cache", "planes-state.json");

const G = globalThis as unknown as {
  __planesState?: State;
  __planesInflight?: Promise<void>;
};

const FT_TO_M = 0.3048;
const KT_TO_MS = 0.514444;

const today = () => new Date().toISOString().slice(0, 10);

async function loadState(): Promise<State> {
  if (G.__planesState) return G.__planesState;
  let state: State = { snapshot: null, day: today(), calls: 0, blockedUntil: 0, lastError: null };
  try {
    state = { ...state, ...JSON.parse(await readFile(STATE_FILE, "utf8")) };
  } catch {
    // No file yet, or unreadable: start fresh.
  }
  G.__planesState = state;
  return state;
}

async function saveState(state: State) {
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state));
  await rename(tmp, STATE_FILE);
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Raw adsb.lol v2 aircraft -> our shape. Feet to metres, knots to m/s. Exported for tests.
export function normalise(raw: unknown): Plane | null {
  const a = raw as Record<string, unknown>;
  const lat = num(a.lat);
  const lon = num(a.lon);
  if (typeof a.hex !== "string" || lat === null || lon === null) return null;
  const onGround = a.alt_baro === "ground";
  const altFt = onGround ? 0 : num(a.alt_baro);
  const speedKt = num(a.gs);
  const vr = num(a.baro_rate);
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const callsign = typeof a.flight === "string" ? a.flight.trim() : "";
  return {
    icao24: a.hex.toLowerCase(),
    callsign: callsign || null,
    lat,
    lon,
    altM: altFt === null ? null : Math.round(altFt * FT_TO_M),
    onGround,
    speedMs: speedKt === null ? null : Math.round(speedKt * KT_TO_MS * 10) / 10,
    headingDeg: num(a.track),
    registration: str(a.r),
    aircraftType: str(a.t),
    vertRateMs: vr === null ? null : Math.round(vr * 0.00508 * 10) / 10, // ft/min to m/s
    posAgeSec: num(a.seen_pos),
    category: str(a.category),
    squawk: str(a.squawk),
  };
}

async function fetchUpstream(state: State) {
  const key = process.env.ADSB_API_KEY;
  if (!key) throw new Error("ADSB_API_KEY is not set");
  const c = ADSB.circles.south;
  const res = await fetch(`${ADSB.baseUrl}/v2/point/${c.lat}/${c.lon}/${c.radiusNm}`, {
    headers: { [ADSB.keyHeader]: key },
    signal: AbortSignal.timeout(ADSB.timeoutMs),
    cache: "no-store",
  });
  state.calls += 1; // count every attempt, retries included
  if (res.status === 429) {
    const wait = Number(res.headers.get("retry-after"));
    state.blockedUntil = Date.now() + (Number.isFinite(wait) && wait > 0 ? wait * 1000 : 3_600_000);
    throw new Error("adsb.lol rate limit (429); backing off");
  }
  if (!res.ok) throw new Error(`adsb.lol returned ${res.status}`);
  const body = (await res.json()) as { ac?: unknown[] };
  const planes = (body.ac ?? []).map(normalise).filter((p): p is Plane => p !== null);
  state.snapshot = {
    source: "adsb.lol",
    circle: "south",
    fetchedAt: new Date().toISOString(),
    count: planes.length,
    planes,
  };
  state.lastError = null;
}

async function refresh() {
  const state = await loadState();
  if (state.day !== today()) {
    state.day = today();
    state.calls = 0;
  }
  try {
    if (Date.now() < state.blockedUntil) throw new Error("backing off after a 429");
    if (state.calls >= ADSB.dailyCallLimit) throw new Error("daily call budget used up");
    await fetchUpstream(state);
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
  } finally {
    await saveState(state);
  }
}

// Every visitor reads this. Upstream is called only when the cache is older than the TTL,
// and concurrent requests share one in-flight call.
export async function getPlanes(): Promise<PlanesResult> {
  const state = await loadState();
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  if (age >= ADSB.cacheTtlMs) {
    G.__planesInflight ??= refresh().finally(() => {
      G.__planesInflight = undefined;
    });
    await G.__planesInflight;
  }
  const fresh =
    state.snapshot !== null && Date.now() - Date.parse(state.snapshot.fetchedAt) < ADSB.cacheTtlMs * 2;
  return { snapshot: state.snapshot, stale: !fresh, error: state.lastError };
}
