import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { TFL, TFL_BUS } from "./feeds";
import { clipToTile, inBusArea, parseLineIds, parseRouteSequence, type BusLine } from "./busRoutesParse";

// The server's saved copy of London's bus routes. One background job fills it slowly from TfL (one line every
// TFL_BUS.gapMs), writes it to .cache/bus-routes.json as it goes, and refreshes each line about monthly. Visitors
// only ever read the saved copy: however many there are, and wherever they look, TfL is asked for the same things.

type Saved = BusLine & { fetchedAt: number };
type File = { version: 1; listedAt: number; ids: string[]; lines: Record<string, Saved> };
type Store = {
  data: File;
  failed: Map<string, number>; // line id -> when it last failed
  rev: number; // bumped when a line arrives, so cut-up tiles are made again
  tiles: Map<string, { rev: number; routes: BusLine[] }>;
  job?: Promise<void>;
  idleUntil: number; // no new job before this
};

const G = globalThis as unknown as { __busRoutes?: Promise<Store> };
const STATE_FILE = path.join(process.cwd(), ".cache", "bus-routes.json");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function load(): Promise<Store> {
  let data: File = { version: 1, listedAt: 0, ids: [], lines: {} };
  try {
    const saved = JSON.parse(await readFile(STATE_FILE, "utf8")) as File;
    if (saved.version === 1) data = saved;
  } catch {
    // Nothing saved yet, or unreadable: start again.
  }
  return { data, failed: new Map(), rev: 1, tiles: new Map(), idleUntil: 0 };
}

async function save(data: File) {
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(data));
  await rename(tmp, STATE_FILE);
}

class TooMany extends Error {
  constructor(readonly waitMs: number) {
    super("TfL returned 429");
  }
}

async function getJson(route: string): Promise<unknown> {
  const key = process.env.TFL_APP_KEY;
  const res = await fetch(`${TFL.baseUrl}${route}${key ? `?app_key=${encodeURIComponent(key)}` : ""}`, {
    signal: AbortSignal.timeout(TFL_BUS.timeoutMs),
    cache: "no-store",
    headers: { "User-Agent": "britain-live" },
  });
  if (res.status === 429) throw new TooMany(Number(res.headers.get("retry-after")) * 1000 || TFL_BUS.backoffMs);
  if (!res.ok) throw new Error(`TfL returned ${res.status} for ${route}`);
  return res.json();
}

// The lines still to fetch: never fetched, or older than a month, and not failed just now.
function due(store: Store): string[] {
  const now = Date.now();
  return store.data.ids.filter((id) => {
    const line = store.data.lines[id];
    if (line && now - line.fetchedAt < TFL_BUS.ttlMs) return false;
    return now - (store.failed.get(id) ?? 0) >= TFL_BUS.retryAfterFailMs;
  });
}

async function fill(store: Store) {
  const { data } = store;
  if (!data.ids.length || Date.now() - data.listedAt >= TFL_BUS.ttlMs) {
    data.ids = parseLineIds(await getJson("/Line/Mode/bus"));
    data.listedAt = Date.now();
    for (const id of Object.keys(data.lines)) if (!data.ids.includes(id)) delete data.lines[id]; // withdrawn routes
    await save(data);
    await sleep(TFL_BUS.gapMs);
  }
  let unsaved = 0;
  let inARow = 0;
  const queue = due(store);
  if (queue.length) console.log(`[bus-routes] fetching ${queue.length} of ${data.ids.length} routes from TfL`);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    try {
      const line = parseRouteSequence(id, await getJson(`/Line/${encodeURIComponent(id)}/Route/Sequence/all`));
      data.lines[id] = { ...line, fetchedAt: Date.now() };
      store.failed.delete(id);
      store.rev++;
      inARow = 0;
      if (++unsaved >= TFL_BUS.saveEvery) {
        await save(data);
        unsaved = 0;
      }
    } catch (e) {
      console.warn(`[bus-routes] ${e instanceof Error ? e.message : e}`);
      if (e instanceof TooMany) {
        await sleep(e.waitMs);
        i--; // the same line again
      } else {
        store.failed.set(id, Date.now());
        if (++inARow >= 3) {
          await sleep(TFL_BUS.backoffMs);
          inARow = 0;
        }
      }
    }
    await sleep(TFL_BUS.gapMs);
  }
  if (unsaved) await save(data);
}

// Starts the job if there is anything to fetch and none is running.
function ensureFill(store: Store) {
  if (store.job || Date.now() < store.idleUntil) return;
  if (store.data.ids.length && Date.now() - store.data.listedAt < TFL_BUS.ttlMs && !due(store).length) return;
  store.job = fill(store)
    .catch((e) => {
      console.warn(`[bus-routes] ${e instanceof Error ? e.message : e}`);
      store.idleUntil = Date.now() + Math.max(TFL_BUS.backoffMs, e instanceof TooMany ? e.waitMs : 0);
    })
    .finally(() => {
      store.job = undefined;
    });
}

export type BusRoutesTile = { routes: BusLine[]; filled: number; total: number; complete: boolean };

// The routes through one map tile, from the saved copy. Never waits for TfL.
export async function busRoutesTile(x: number, y: number): Promise<BusRoutesTile> {
  const store = await (G.__busRoutes ??= load());
  ensureFill(store);
  const filled = Object.keys(store.data.lines).length;
  const total = store.data.ids.length;
  const complete = total > 0 && filled >= total * 0.98; // a few lines may have no route to give
  if (!inBusArea(x, y)) return { routes: [], filled, total, complete };
  const key = `${x}/${y}`;
  let tile = store.tiles.get(key);
  if (!tile || tile.rev !== store.rev) {
    tile = { rev: store.rev, routes: clipToTile(Object.values(store.data.lines), x, y) };
    store.tiles.set(key, tile);
  }
  return { routes: tile.routes, filled, total, complete };
}
