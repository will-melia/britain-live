import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { TFL, TRAFFIC_REAL } from "./feeds";
import {
  buildProfiles,
  parseCorridors,
  parseDisruptions,
  parseSites,
  pickSites,
  type Corridor,
  type Incident,
  type Site,
  type SiteProfile,
} from "./trafficRealParse";

// Server-side collectors for the real traffic that shapes the simulated cars. Visitors only read these caches,
// so the number of upstream calls does not depend on how many people look at the map.

// ---- TfL road disruptions and corridor status: live, one cache for everyone ----

export type RoadIncidentsSnapshot = { fetchedAt: string; incidents: Incident[]; corridors: Corridor[] };
export type RoadIncidentsResult = { snapshot: RoadIncidentsSnapshot | null; error: string | null };

type IncidentState = { snapshot: RoadIncidentsSnapshot | null; lastError: string | null; failedAt: number };
const G = globalThis as unknown as {
  __trafficIncidents?: IncidentState;
  __trafficIncidentsInflight?: Promise<void>;
  __trafficSites?: SitesState;
  __trafficSitesInflight?: Promise<void>;
};

async function getJson(url: string, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: "no-store", headers: { "User-Agent": "britain-live" } });
  if (res.status === 204) return null; // WebTRIS answers 204 when it has no data for the dates asked
  if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
  return res.json();
}

async function refreshIncidents(state: IncidentState) {
  try {
    const [disruptions, roads] = await Promise.all([
      getJson(`${TFL.baseUrl}/Road/all/Disruption`, TRAFFIC_REAL.tflTimeoutMs),
      getJson(`${TFL.baseUrl}/Road`, TRAFFIC_REAL.tflTimeoutMs),
    ]);
    const now = Date.now();
    state.snapshot = {
      fetchedAt: new Date(now).toISOString(),
      incidents: parseDisruptions(disruptions, now),
      corridors: parseCorridors(roads),
    };
    state.lastError = null;
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
    state.failedAt = Date.now();
  }
}

// TfL is called at most once a minute (two calls), however many people have the map open.
export async function getRoadIncidents(): Promise<RoadIncidentsResult> {
  const state = (G.__trafficIncidents ??= { snapshot: null, lastError: null, failedAt: 0 });
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  const coolingDown = Date.now() - state.failedAt < TRAFFIC_REAL.tflRetryAfterFailMs;
  if (age >= TRAFFIC_REAL.tflDisruptionTtlMs && !coolingDown) {
    G.__trafficIncidentsInflight ??= refreshIncidents(state).finally(() => {
      G.__trafficIncidentsInflight = undefined;
    });
    await G.__trafficIncidentsInflight;
  }
  return { snapshot: state.snapshot, error: state.lastError };
}

// ---- National Highways WebTRIS: a typical week of speed and flow, kept for days ----

export type SpeedsSnapshot = {
  fetchedAt: string;
  from: string; // first and last day of the week measured, yyyy-mm-dd
  to: string;
  sites: SiteProfile[];
};
export type SpeedsResult = { snapshot: SpeedsSnapshot | null; error: string | null };

type SitesState = { snapshot: SpeedsSnapshot | null; lastError: string | null; failedAt: number };

const STATE_FILE = path.join(process.cwd(), ".cache", "traffic-speeds.json");

async function loadSites(): Promise<SitesState> {
  if (G.__trafficSites) return G.__trafficSites;
  const state: SitesState = { snapshot: null, lastError: null, failedAt: 0 };
  try {
    state.snapshot = JSON.parse(await readFile(STATE_FILE, "utf8")) as SpeedsSnapshot;
  } catch {
    // Nothing saved yet, or unreadable: fetch.
  }
  // Another request may have loaded it while this one was reading: all must share one state.
  return (G.__trafficSites ??= state);
}

const ddmmyyyy = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}${String(d.getUTCMonth() + 1).padStart(2, "0")}${d.getUTCFullYear()}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The last day with data, found from a site that reports: one call counts the rows, one reads the last of them.
async function lastDayWithData(base: string, probe: Site): Promise<Date | null> {
  const start = new Date(Date.now() - 800 * 86_400_000);
  const range = `sites=${probe.id}&start_date=${ddmmyyyy(start)}&end_date=${ddmmyyyy(new Date())}`;
  const head = (await getJson(`${base}/reports/Daily?${range}&page=1&page_size=1`, TRAFFIC_REAL.webtris.timeoutMs)) as { Header?: { row_count?: number } } | null;
  const rows = head?.Header?.row_count;
  if (!rows) return null;
  const last = (await getJson(`${base}/reports/Daily?${range}&page=${rows}&page_size=1`, TRAFFIC_REAL.webtris.timeoutMs)) as { Rows?: { "Report Date"?: string }[] } | null;
  const day = last?.Rows?.[0]?.["Report Date"]?.slice(0, 10);
  return day ? new Date(`${day}T00:00:00Z`) : null;
}

async function fetchSpeeds(): Promise<SpeedsSnapshot> {
  const w = TRAFFIC_REAL.webtris;
  const all = parseSites(await getJson(`${w.baseUrl}/sites`, w.timeoutMs));
  const picked = pickSites(all, w.cellLat, w.cellLon, w.maxSites);
  if (!picked.length) throw new Error("WebTRIS listed no active sites");
  // Sites that stopped reporting have no recent rows, so the week is found from a handful of probes.
  let end: Date | null = null;
  for (const probe of picked.slice(0, 5)) {
    end = await lastDayWithData(w.baseUrl, probe);
    if (end) break;
    await sleep(w.gapBetweenCallsMs);
  }
  if (!end) throw new Error("WebTRIS has no recent data");
  const start = new Date(end.getTime() - (w.windowDays - 1) * 86_400_000);
  const byName = new Map(picked.map((s) => [s.name, s]));
  const profiles: SiteProfile[] = [];
  for (let i = 0; i < picked.length; i += w.sitesPerCall) {
    const batch = picked.slice(i, i + w.sitesPerCall);
    const rows: unknown[] = [];
    for (let page = 1; ; page++) {
      const body = (await getJson(
        `${w.baseUrl}/reports/Daily?sites=${batch.map((s) => s.id).join(",")}&start_date=${ddmmyyyy(start)}&end_date=${ddmmyyyy(end)}&page=${page}&page_size=20000`,
        w.timeoutMs,
      )) as { Rows?: unknown[]; Header?: { links?: { rel?: string }[] } } | null;
      rows.push(...(body?.Rows ?? []));
      if (!body?.Header?.links?.some((l) => l.rel === "nextPage") || page >= 6) break;
      await sleep(w.gapBetweenCallsMs);
    }
    profiles.push(...buildProfiles(rows, byName));
    await sleep(w.gapBetweenCallsMs);
  }
  if (!profiles.length) throw new Error("WebTRIS sent no usable counts");
  return { fetchedAt: new Date().toISOString(), from: iso(start), to: iso(end), sites: profiles };
}

async function refreshSpeeds(state: SitesState) {
  try {
    const snapshot = await fetchSpeeds();
    state.snapshot = snapshot;
    state.lastError = null;
    await mkdir(path.dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    await writeFile(tmp, JSON.stringify(snapshot));
    await rename(tmp, STATE_FILE);
  } catch (e) {
    state.lastError = e instanceof Error ? e.message : String(e);
    state.failedAt = Date.now();
  }
}

// WebTRIS is called at most once a week (about 20 calls), and the result is saved to disk, so a restart does not
// call it again. The first caller waits for the fetch only if nothing is saved; later ones read the cache.
export async function getSpeeds(): Promise<SpeedsResult> {
  const state = await loadSites();
  const age = state.snapshot ? Date.now() - Date.parse(state.snapshot.fetchedAt) : Infinity;
  const coolingDown = Date.now() - state.failedAt < TRAFFIC_REAL.webtris.retryAfterFailMs;
  if (age >= TRAFFIC_REAL.webtris.ttlMs && !coolingDown) {
    G.__trafficSitesInflight ??= refreshSpeeds(state).finally(() => {
      G.__trafficSitesInflight = undefined;
    });
    // A saved (stale) copy is served at once while the fresh one is fetched; with none saved, wait.
    if (!state.snapshot) await G.__trafficSitesInflight;
  }
  return { snapshot: state.snapshot, error: state.lastError };
}
