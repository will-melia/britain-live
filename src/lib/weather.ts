import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { OPEN_METEO, WEATHER_CITIES } from "./feeds";

export type CityWeather = {
  name: string;
  lat: number;
  lon: number;
  tempC: number; // rounded to the nearest degree
  code: number; // WMO weather code
  isDay: boolean;
};

export type WeatherSnapshot = {
  source: "open-meteo";
  fetchedAt: string; // ISO time of our upstream call
  cities: CityWeather[];
};

export type WeatherResult = { snapshot: WeatherSnapshot | null; stale: boolean; error: string | null };

type State = { snapshot: WeatherSnapshot | null; lastError: string | null; failedAt: number };

const STATE_FILE = path.join(process.cwd(), ".cache", "weather-state.json");
const RETRY_AFTER_FAIL_MS = 5 * 60_000; // never hammer upstream after an error

const G = globalThis as unknown as { __weatherState?: State; __weatherInflight?: Promise<void> };

async function loadState(): Promise<State> {
  if (G.__weatherState) return G.__weatherState;
  let state: State = { snapshot: null, lastError: null, failedAt: 0 };
  try {
    state = { ...state, ...JSON.parse(await readFile(STATE_FILE, "utf8")) };
  } catch {
    // No file yet, or unreadable: start fresh.
  }
  G.__weatherState = state;
  return state;
}

async function saveState(state: State) {
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state));
  await rename(tmp, STATE_FILE);
}

type Current = { temperature_2m?: unknown; weather_code?: unknown; is_day?: unknown };

// One batched request for all cities. Open-Meteo returns an array in the same order.
async function fetchUpstream(state: State) {
  const url = new URL(OPEN_METEO.baseUrl);
  url.searchParams.set("latitude", WEATHER_CITIES.map((c) => c[1]).join(","));
  url.searchParams.set("longitude", WEATHER_CITIES.map((c) => c[2]).join(","));
  url.searchParams.set("current", "temperature_2m,weather_code,is_day");
  url.searchParams.set("timezone", "UTC");
  const res = await fetch(url, { signal: AbortSignal.timeout(OPEN_METEO.timeoutMs), cache: "no-store" });
  if (!res.ok) throw new Error(`Open-Meteo returned ${res.status}`);
  const body = (await res.json()) as { current?: Current }[];
  if (!Array.isArray(body) || body.length !== WEATHER_CITIES.length) throw new Error("Open-Meteo returned an unexpected shape");
  const cities: CityWeather[] = [];
  body.forEach((row, i) => {
    const c = row.current;
    const [name, lat, lon] = WEATHER_CITIES[i];
    if (!c || typeof c.temperature_2m !== "number" || typeof c.weather_code !== "number") return;
    cities.push({ name, lat, lon, tempC: Math.round(c.temperature_2m), code: c.weather_code, isDay: c.is_day !== 0 });
  });
  if (cities.length === 0) throw new Error("Open-Meteo returned no usable cities");
  state.snapshot = { source: "open-meteo", fetchedAt: new Date().toISOString(), cities };
  state.lastError = null;
}

async function refresh() {
  const state = await loadState();
  try {
    await fetchUpstream(state);
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
    state.failedAt = Date.now();
  } finally {
    await saveState(state);
  }
}

// Every visitor reads this. Upstream is called only when the cache is older than the TTL,
// and concurrent requests share one in-flight call.
export async function getWeather(): Promise<WeatherResult> {
  const state = await loadState();
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  const coolingDown = Date.now() - state.failedAt < RETRY_AFTER_FAIL_MS;
  if (age >= OPEN_METEO.cacheTtlMs && !coolingDown) {
    G.__weatherInflight ??= refresh().finally(() => {
      G.__weatherInflight = undefined;
    });
    await G.__weatherInflight;
  }
  const fresh = state.snapshot !== null && Date.now() - Date.parse(state.snapshot.fetchedAt) < OPEN_METEO.cacheTtlMs * 2;
  return { snapshot: state.snapshot, stale: !fresh, error: state.lastError };
}
