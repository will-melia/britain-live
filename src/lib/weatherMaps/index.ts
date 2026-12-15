import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { MET_OFFICE } from "../feeds";
import { encodePng } from "./png.ts";
import {
  MODEL_BOX,
  RADAR_BOX,
  fogColour,
  overlayGrid,
  packFractions,
  radarColour,
  radarSampler,
  renderOverlay,
  ukvPixelMap,
  ukvSampler,
} from "./render.ts";
import {
  CACHE_DIR,
  NotFound,
  exists,
  fetchCloudLevels,
  fetchModelField,
  fetchRadar,
  modelKey,
  utcStamp,
} from "./sources.ts";

// Weather map layers (rain radar, fog, cloud) from Met Office open data, CC BY-SA 4.0.
// One shared cache on disk. Visitors read it; only this module calls the Met Office buckets,
// at most one radar check every 5 minutes and one model refresh per hour, however many visitors.

export type LayerKey = "radar" | "fog" | "cloud";
export const LAYER_KEYS: readonly LayerKey[] = ["radar", "fog", "cloud"];

// Cloud is a 3D volume. These model height levels (metres above the model's ground) plus the 2D
// high-cloud field are packed three to a picture, one per colour channel, so the browser can draw
// each as a slice at its own height. Five pictures hold up to 15 channels.
export const CLOUD_LEVELS_M = [150, 300, 500, 800, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000, 6000] as const;
export const HIGH_CLOUD_M = 8000; // typical height of the model's "high cloud" (above about 6 km)
const CLOUD_CHANNELS = CLOUD_LEVELS_M.length + 1;
const CLOUD_PICTURES = Math.ceil(CLOUD_CHANNELS / 3);

// Names of the cached pictures. Fog and radar are one picture each, cloud is several.
export type PictureName = "radar" | "fog" | `cloud-${number}`;
export function isPictureName(name: string): name is PictureName {
  if (name === "radar" || name === "fog") return true;
  const m = /^cloud-(\d+)$/.exec(name);
  return !!m && Number(m[1]) < CLOUD_PICTURES;
}
type LayerRecord = {
  kind: "observed" | "model";
  validAt: string; // ISO time the picture is valid for
  runAt?: string; // model only: start of the forecast run it came from
  fetchedAt: string; // ISO time we downloaded it
};

type Feed = "radar" | "model";

// Bump when the picture size, box or colours change, so old cached pictures are not reused.
const SCHEMA = 3;

type State = {
  schema: number;
  layers: Partial<Record<LayerKey, LayerRecord>>;
  checkedAt: Record<Feed, number>; // epoch ms of the last upstream look, successful or not
  nextTry: Record<Feed, number>; // epoch ms, set by backoff after failures
  failures: Record<Feed, number>;
  lastError: Record<Feed, string | null>;
};

// The overlay geometry never changes, so build each once.
const grids: { radar?: ReturnType<typeof overlayGrid>; model?: ReturnType<typeof overlayGrid> } = {};
const radarGrid = () => (grids.radar ??= overlayGrid(RADAR_BOX));
const modelGrid = () => (grids.model ??= overlayGrid(MODEL_BOX));
const gridFor = (key: LayerKey) => (key === "radar" ? radarGrid() : modelGrid());

const STATE_FILE = path.join(CACHE_DIR, "state.json");
const png = (name: PictureName) => path.join(CACHE_DIR, `${name}.png`);

const G = globalThis as unknown as {
  __weatherMapsState?: State;
  __weatherMapsInflight?: Partial<Record<Feed, Promise<void>>>;
};

const freshState = (): State => ({
  schema: SCHEMA,
  layers: {},
  checkedAt: { radar: 0, model: 0 },
  nextTry: { radar: 0, model: 0 },
  failures: { radar: 0, model: 0 },
  lastError: { radar: null, model: null },
});

async function loadState(): Promise<State> {
  if (G.__weatherMapsState) return G.__weatherMapsState;
  let state = freshState();
  try {
    const saved = JSON.parse(await readFile(STATE_FILE, "utf8")) as Partial<State>;
    if (saved.schema === SCHEMA) state = { ...state, ...saved };
  } catch {
    // No file yet, or unreadable: start empty.
  }
  G.__weatherMapsState = state;
  return state;
}

// The radar and model refreshes run at the same time and both save state, so each write gets
// its own temp file; a shared name would let one rename the other's file away.
let writeSeq = 0;
async function writeAtomic(file: string, data: string | Uint8Array) {
  await mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.${++writeSeq}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, file);
}

const saveState = (state: State) => writeAtomic(STATE_FILE, JSON.stringify(state));

const writePicture = (name: PictureName, rgba: Uint8Array, grid: { width: number; height: number }) =>
  writeAtomic(png(name), encodePng(grid.width, grid.height, rgba));

async function storeLayer(state: State, key: LayerKey, rec: LayerRecord) {
  state.layers[key] = rec;
  await saveState(state);
}

function failed(state: State, feed: Feed, e: unknown) {
  state.failures[feed] += 1;
  // 2, 4, 8, 16, then at most 30 minutes between tries.
  state.nextTry[feed] = Date.now() + Math.min(30 * 60_000, 60_000 * 2 ** state.failures[feed]);
  state.lastError[feed] = e instanceof Error ? e.message : String(e);
}

function succeeded(state: State, feed: Feed) {
  state.failures[feed] = 0;
  state.nextTry[feed] = 0;
  state.lastError[feed] = null;
}

// ---- Radar: newest 15-minute frame ----

async function refreshRadar() {
  const state = await loadState();
  state.checkedAt.radar = Date.now();
  try {
    const stepMs = MET_OFFICE.radarFramesMin * 60_000;
    const newest = Math.floor(Date.now() / stepMs) * stepMs;
    const have = state.layers.radar ? Date.parse(state.layers.radar.validAt) : 0;
    for (let k = 0; k < MET_OFFICE.radarMaxLookbackFrames; k++) {
      const t = newest - k * stepMs;
      if (t <= have) break; // nothing newer than what we already show
      let frame;
      try {
        frame = await fetchRadar(new Date(t));
      } catch (e) {
        if (!(e instanceof NotFound)) throw e;
        continue; // frame not published yet, try the previous one
      }
      const grid = radarGrid();
      const rgba = renderOverlay(grid, radarSampler(frame.rainMmH, MET_OFFICE.radarGrid), radarColour);
      await writePicture("radar", rgba, grid);
      await storeLayer(state, "radar", {
        kind: "observed",
        validAt: new Date(t).toISOString(),
        fetchedAt: new Date().toISOString(),
      });
      break;
    }
    succeeded(state, "radar");
  } catch (e) {
    failed(state, "radar", e);
  } finally {
    await saveState(state).catch(() => {}); // a failed save must not become an unhandled rejection
  }
}

// ---- Fog and 3D cloud: UKV 2 km model, fields valid at the current hour ----

const FOG_VARIABLE = "fog_fraction_at_screen_level";
const CLOUD_VOLUME_VARIABLE = "cloud_amount_on_height_levels";
const HIGH_CLOUD_VARIABLE = "cloud_amount_of_high_cloud";

async function refreshModel() {
  const state = await loadState();
  state.checkedAt.model = Date.now();
  try {
    const hourMs = 3_600_000;
    const nowHour = Math.floor(Date.now() / hourMs) * hourMs;
    let found: { validAt: Date; run: Date; lead: number } | null = null;
    // Freshest run first. If this hour has no run yet, fall back to the previous hours.
    for (let back = 0; back < 3 && !found; back++) {
      const validAt = new Date(nowHour - back * hourMs);
      for (let lead = 1; lead <= MET_OFFICE.modelMaxLeadHours && !found; lead++) {
        const run = new Date(validAt.getTime() - lead * hourMs);
        if (await exists(MET_OFFICE.modelBucket, modelKey(run, validAt, lead, CLOUD_VOLUME_VARIABLE))) {
          found = { validAt, run, lead };
        }
      }
    }
    if (!found) throw new Error("no recent UKV model run found");
    const grid = modelGrid();
    const record = (): LayerRecord => ({
      kind: "model",
      validAt: found.validAt.toISOString(),
      runAt: found.run.toISOString(),
      fetchedAt: new Date().toISOString(),
    });

    // Fog: a coloured picture of the screen-level fog fraction.
    const fogField = await fetchModelField(modelKey(found.run, found.validAt, found.lead, FOG_VARIABLE));
    const fogSample = ukvSampler(fogField.data, fogField.grid);
    await writePicture(
      "fog",
      renderOverlay(grid, (lon, lat) => Math.min(1, Math.max(0, fogSample(lon, lat))), fogColour),
      grid,
    );
    await storeLayer(state, "fog", record());

    // Cloud: the model's real 3D volume (13 height levels) plus the high-cloud sheet, as raw fractions.
    const volume = await fetchCloudLevels(modelKey(found.run, found.validAt, found.lead, CLOUD_VOLUME_VARIABLE), CLOUD_LEVELS_M);
    const high = await fetchModelField(modelKey(found.run, found.validAt, found.lead, HIGH_CLOUD_VARIABLE));
    const pixels = ukvPixelMap(grid, volume.grid);
    const fields: ArrayLike<number>[] = [...volume.levels, high.data];
    for (let p = 0; p < CLOUD_PICTURES; p++) {
      await writePicture(`cloud-${p}`, packFractions(grid, pixels, fields.slice(p * 3, p * 3 + 3)), grid);
    }
    await storeLayer(state, "cloud", record());
    succeeded(state, "model");
  } catch (e) {
    failed(state, "model", e);
  } finally {
    await saveState(state).catch(() => {}); // a failed save must not become an unhandled rejection
  }
}

// ---- Public API ----

function dueFor(state: State, feed: Feed): boolean {
  const now = Date.now();
  if (now < state.nextTry[feed]) return false;
  if (feed === "radar") return now - state.checkedAt.radar >= MET_OFFICE.radarCheckMs;
  const rec = state.layers.fog;
  const hourNow = Math.floor(now / 3_600_000) * 3_600_000;
  const newHour = !rec || Date.parse(rec.validAt) < hourNow;
  const age = rec ? now - Date.parse(rec.fetchedAt) : Infinity;
  return now - state.checkedAt.model >= MET_OFFICE.modelCheckMs && (newHour || age >= MET_OFFICE.modelRefetchMs);
}

function kick(state: State, feed: Feed): Promise<void> | undefined {
  const inflight = (G.__weatherMapsInflight ??= {});
  if (!inflight[feed] && dueFor(state, feed)) {
    inflight[feed] = (feed === "radar" ? refreshRadar() : refreshModel()).finally(() => {
      inflight[feed] = undefined;
    });
  }
  return inflight[feed];
}

export type LayerStatus = {
  key: LayerKey;
  coordinates: ReturnType<typeof overlayGrid>["coordinates"]; // image corners, top-left clockwise, [lon, lat]
  kind: "observed" | "model";
  validAt: string;
  runAt: string | null;
  ageSec: number; // how old the picture's valid time is
  stale: boolean;
  url: string; // radar, fog: the coloured picture, cache-busted by valid time
  // cloud only: packed pictures (three levels each, red then green then blue) and the height of each level
  urls?: string[];
  heightsM?: number[];
};

export type WeatherMapsStatus = {
  layers: Partial<Record<LayerKey, LayerStatus>>;
  errors: Partial<Record<Feed, string>>;
  attribution: string;
  licenceUrl: string;
};

// Every visitor reads this. With nothing cached yet the first request waits for the download;
// afterwards a refresh runs in the background and visitors keep getting the current picture.
export async function getWeatherMaps(): Promise<WeatherMapsStatus> {
  const state = await loadState();
  const pending = (["radar", "model"] as const).map((feed) => ({ feed, p: kick(state, feed) }));
  const empty = (feed: Feed) => (feed === "radar" ? !state.layers.radar : !state.layers.fog || !state.layers.cloud);
  await Promise.all(pending.filter(({ feed, p }) => p && empty(feed)).map(({ p }) => p));

  const now = Date.now();
  const layers: WeatherMapsStatus["layers"] = {};
  for (const key of LAYER_KEYS) {
    const rec = state.layers[key];
    if (!rec) continue;
    const ageMs = now - Date.parse(rec.validAt);
    const stamp = `${utcStamp(new Date(rec.validAt), true)}-${utcStamp(new Date(rec.fetchedAt), true)}`;
    layers[key] = {
      key,
      coordinates: gridFor(key).coordinates,
      kind: rec.kind,
      validAt: rec.validAt,
      runAt: rec.runAt ?? null,
      ageSec: Math.round(ageMs / 1000),
      stale: ageMs > (rec.kind === "observed" ? MET_OFFICE.radarStaleMs : MET_OFFICE.modelStaleMs),
      url: `/api/weather-maps/${key === "cloud" ? "cloud-0" : key}?v=${stamp}`,
      ...(key === "cloud"
        ? {
            urls: Array.from({ length: CLOUD_PICTURES }, (_, p) => `/api/weather-maps/cloud-${p}?v=${stamp}`),
            heightsM: [...CLOUD_LEVELS_M, HIGH_CLOUD_M],
          }
        : {}),
    };
  }
  const errors: WeatherMapsStatus["errors"] = {};
  if (state.lastError.radar) errors.radar = state.lastError.radar;
  if (state.lastError.model) errors.model = state.lastError.model;
  return {
    layers,
    errors,
    attribution: MET_OFFICE.attribution,
    licenceUrl: MET_OFFICE.licenceUrl,
  };
}

export async function readLayerPng(name: PictureName): Promise<Buffer | null> {
  try {
    return await readFile(png(name));
  } catch {
    return null;
  }
}
