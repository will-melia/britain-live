import "server-only";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { MET_OFFICE } from "../feeds";
import { makeLaea } from "./projections.ts";
import type { UkvGridSpec } from "./render.ts";

// Download and decode the Met Office files. Only the server collector calls this.

export const CACHE_DIR = path.join(process.cwd(), ".cache", "weather-maps");

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function utcStamp(d: Date, withMinutes: boolean) {
  const base = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}`;
  return withMinutes ? base + pad(d.getUTCMinutes()) : base;
}

export function radarKey(validAt: Date) {
  const day = `${validAt.getUTCFullYear()}/${pad(validAt.getUTCMonth() + 1)}/${pad(validAt.getUTCDate())}`;
  return `radar/${day}/${utcStamp(validAt, true)}_ODIM_ng_radar_rainrate_composite_1km_UK.h5`;
}

// Model run folder and file, e.g. uk-deterministic-2km/20261215T1700Z/20261215T2100Z-PT0004H00M-fog_fraction_at_screen_level.nc
export function modelKey(run: Date, validAt: Date, leadHours: number, variable: string) {
  const t = (d: Date) => `${utcStamp(d, false).slice(0, 8)}T${pad(d.getUTCHours())}00Z`;
  return `uk-deterministic-2km/${t(run)}/${t(validAt)}-PT${pad(leadHours, 4)}H00M-${variable}.nc`;
}

export class NotFound extends Error {}

async function request(url: string, method: "GET" | "HEAD") {
  const res = await fetch(url, {
    method,
    signal: AbortSignal.timeout(MET_OFFICE.timeoutMs),
    cache: "no-store",
  });
  if (res.status === 404 || res.status === 403) throw new NotFound(`${res.status} ${url}`); // S3 answers 403 for a missing key without list rights
  if (!res.ok) throw new Error(`Met Office bucket returned ${res.status}`);
  return res;
}

export async function exists(bucket: string, key: string) {
  try {
    await request(`${bucket}/${key}`, "HEAD");
    return true;
  } catch (e) {
    if (e instanceof NotFound) return false;
    throw e;
  }
}

// The narrow slice of h5wasm we use. h5wasm's own types are broad unions, so we describe only what we read.
type H5Dataset = { shape: number[]; value: unknown; attrs: Record<string, { value: unknown }> };
type H5File = {
  keys(): string[];
  get(name: string): unknown;
  close(): void;
};
type H5Module = { ready: Promise<unknown>; File: new (path: string, mode: string) => H5File };

let h5Promise: Promise<H5Module> | undefined;
async function loadH5() {
  h5Promise ??= (async () => {
    const mod = (await import("h5wasm/node")) as unknown as H5Module;
    await mod.ready;
    return mod;
  })();
  return h5Promise;
}

// h5wasm reads real files in Node, so the download goes to the cache folder first and is deleted after.
async function withFile<T>(bucket: string, key: string, read: (file: H5File) => T): Promise<T> {
  const res = await request(`${bucket}/${key}`, "GET");
  const bytes = new Uint8Array(await res.arrayBuffer());
  await mkdir(CACHE_DIR, { recursive: true });
  const tmp = path.join(CACHE_DIR, `download-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.h5`);
  await writeFile(tmp, bytes);
  try {
    const { File } = await loadH5();
    const file = new File(tmp, "r");
    try {
      return read(file);
    } finally {
      file.close();
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

const first = (v: unknown): number => {
  const x = Array.isArray(v) || ArrayBuffer.isView(v) ? (v as ArrayLike<number>)[0] : v;
  const n = Number(x);
  if (!Number.isFinite(n)) throw new Error("unreadable number in Met Office file");
  return n;
};

// ---- Radar ----

export type RadarFrame = { rainMmH: Float32Array; rows: number; cols: number };

export async function fetchRadar(validAt: Date): Promise<RadarFrame> {
  return withFile(MET_OFFICE.radarBucket, radarKey(validAt), (file) => {
    const ds = file.get("dataset1/data1/data") as H5Dataset | null;
    const what = file.get("dataset1/data1/what") as { attrs: Record<string, { value: unknown }> } | null;
    if (!ds || ds.shape.length !== 2) throw new Error("radar file has no 2-D rain rate dataset");
    const [rows, cols] = ds.shape;
    const g = MET_OFFICE.radarGrid;
    // The grid origin is fixed in feeds.ts. If the size ever changes, the origin is no longer trustworthy.
    if (rows !== g.rows || cols !== g.cols) throw new Error(`radar grid is ${cols}x${rows}, expected ${g.cols}x${g.rows}`);
    const quantity = what?.attrs.quantity?.value;
    if (quantity !== undefined && String(quantity) !== "RATE") throw new Error(`radar quantity is ${String(quantity)}, expected RATE`);
    const gain = what?.attrs.gain ? first(what.attrs.gain.value) : 1;
    const offset = what?.attrs.offset ? first(what.attrs.offset.value) : 0;
    const raw = ds.value as Float32Array;
    const rainMmH = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) rainMmH[i] = raw[i] < 0 ? -1 : raw[i] * gain + offset;
    return { rainMmH, rows, cols };
  });
}

// ---- UKV model fields ----

export type ModelField = { data: Float32Array; grid: UkvGridSpec };

// The grid is read from the file itself. We only accept the projection we have verified.
export async function fetchModelField(key: string): Promise<ModelField> {
  return withFile(MET_OFFICE.modelBucket, key, (file) => {
    const xsDs = file.get("projection_x_coordinate") as H5Dataset | null;
    const ysDs = file.get("projection_y_coordinate") as H5Dataset | null;
    const proj = file.get("lambert_azimuthal_equal_area") as { attrs: Record<string, { value: unknown }> } | null;
    if (!xsDs || !ysDs || !proj) throw new Error("model file has no grid coordinates");
    const xs = xsDs.value as Float32Array;
    const ys = ysDs.value as Float32Array;
    const a = proj.attrs;
    const params = {
      lon0: first(a.longitude_of_projection_origin.value),
      lat0: first(a.latitude_of_projection_origin.value),
      a: first(a.semi_major_axis.value),
      b: first(a.semi_minor_axis.value),
    };
    if (Math.abs(params.lon0 + 2.5) > 1e-6 || Math.abs(params.lat0 - 54.9) > 1e-6) {
      throw new Error("model grid projection changed; re-check before using it");
    }
    // The field is the one 2-D variable shaped [y, x].
    let ds: H5Dataset | null = null;
    for (const name of file.keys()) {
      const d = file.get(name) as H5Dataset | null;
      if (d && Array.isArray(d.shape) && d.shape.length === 2 && d.shape[0] === ys.length && d.shape[1] === xs.length) {
        ds = d;
        break;
      }
    }
    if (!ds) throw new Error("model file has no 2-D field on the grid");
    return { data: ds.value as Float32Array, grid: { xs, ys, laea: makeLaea(params) } };
  });
}

// ---- UKV 3D cloud: cloud_amount_on_height_levels, 33 levels from 5 m to 6 km ----

export type CloudLevels = { levels: Float32Array[]; heightsM: number[]; grid: UkvGridSpec };

// Reads only the wanted height levels (one hyperslab each), so the 130 MB the whole volume would
// need in memory is never allocated. Heights are metres above the model's ground (CF "height").
export async function fetchCloudLevels(key: string, wantedM: readonly number[]): Promise<CloudLevels> {
  return withFile(MET_OFFICE.modelBucket, key, (file) => {
    const vol = file.get("cloud_volume_fraction_in_atmosphere_layer") as
      | (H5Dataset & { slice(ranges: ([number, number] | [])[]): unknown })
      | null;
    const hDs = file.get("height") as H5Dataset | null;
    const xsDs = file.get("projection_x_coordinate") as H5Dataset | null;
    const ysDs = file.get("projection_y_coordinate") as H5Dataset | null;
    const proj = file.get("lambert_azimuthal_equal_area") as { attrs: Record<string, { value: unknown }> } | null;
    if (!vol || !hDs || !xsDs || !ysDs || !proj) throw new Error("3D cloud file is missing expected variables");
    const heights = Array.from(hDs.value as Float32Array);
    const xs = xsDs.value as Float32Array;
    const ys = ysDs.value as Float32Array;
    if (vol.shape.length !== 3 || vol.shape[0] !== heights.length || vol.shape[1] !== ys.length || vol.shape[2] !== xs.length) {
      throw new Error("3D cloud variable is not [height, y, x]");
    }
    const a = proj.attrs;
    const params = {
      lon0: first(a.longitude_of_projection_origin.value),
      lat0: first(a.latitude_of_projection_origin.value),
      a: first(a.semi_major_axis.value),
      b: first(a.semi_minor_axis.value),
    };
    if (Math.abs(params.lon0 + 2.5) > 1e-6 || Math.abs(params.lat0 - 54.9) > 1e-6) {
      throw new Error("model grid projection changed; re-check before using it");
    }
    const levels: Float32Array[] = [];
    const used: number[] = [];
    for (const want of wantedM) {
      let best = 0;
      for (let i = 1; i < heights.length; i++) if (Math.abs(heights[i] - want) < Math.abs(heights[best] - want)) best = i;
      if (Math.abs(heights[best] - want) > 1) throw new Error(`no ${want} m level in the 3D cloud file`);
      const slab = vol.slice([[best, best + 1], [], []]) as Float32Array | null;
      if (!slab || slab.length !== ys.length * xs.length) throw new Error("could not read a cloud level");
      levels.push(Float32Array.from(slab));
      used.push(heights[best]);
    }
    return { levels, heightsM: used, grid: { xs, ys, laea: makeLaea(params) } };
  });
}
