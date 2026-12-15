// Turns a gridded field into a transparent RGBA picture that MapLibre can stretch over the map.
// Pure functions: no I/O, no framework imports, so they can be tested with plain `node --test`.

import { lonLatToBng, latToMercY, mercYToLat, type Laea } from "./projections.ts";

// Each picture covers a lon/lat box and is sampled linearly in Web Mercator, which is how MapLibre
// stretches an image source between its four corner coordinates.
// Radar: the UK composite's reach at about 1 km per pixel (0.015 degrees).
export const RADAR_BOX = { west: -11.5, east: 3.5, south: 49.0, north: 61.5, widthPx: 1000 } as const;
// Fog and cloud: the whole area the map lets you pan to (maxBounds in UkMap), so the picture has no
// visible edge. The model grid is 2 km, so 0.03 degrees per pixel loses nothing.
export const MODEL_BOX = { west: -14, east: 7, south: 48, north: 63, widthPx: 700 } as const;

export type OverlayGrid = {
  width: number;
  height: number;
  lons: Float64Array; // longitude of each column
  lats: Float64Array; // latitude of each row, row 0 = north
  // MapLibre image-source corners: top-left, top-right, bottom-right, bottom-left, as [lon, lat].
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
};

type Box = { west: number; east: number; south: number; north: number; widthPx: number };

export function overlayGrid(box: Box = RADAR_BOX): OverlayGrid {
  const { west, east, south, north, widthPx } = box;
  const yTop = latToMercY(north);
  const yBottom = latToMercY(south);
  const lonStep = (east - west) / widthPx;
  const metresPerPx = (lonStep * Math.PI * 6378137) / 180;
  const height = Math.round((yTop - yBottom) / metresPerPx);
  const lons = new Float64Array(widthPx);
  for (let i = 0; i < widthPx; i++) lons[i] = west + (i + 0.5) * lonStep; // pixel centres
  const lats = new Float64Array(height);
  for (let j = 0; j < height; j++) lats[j] = mercYToLat(yTop - ((j + 0.5) * (yTop - yBottom)) / height);
  return {
    width: widthPx,
    height,
    lons,
    lats,
    coordinates: [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ],
  };
}

// ---- Samplers: (lon, lat) -> value, NaN where the grid has no data ----

export type RadarGridSpec = { cols: number; rows: number; cellM: number; westM: number; northM: number };

// UK radar composite: British National Grid, row 0 at the north edge. Values are rain rate in
// mm/h; negative means no radar coverage. Nearest cell, because cells are about one map pixel.
export function radarSampler(data: Float32Array, g: RadarGridSpec) {
  return (lon: number, lat: number): number => {
    const [e, n] = lonLatToBng(lon, lat);
    const col = Math.floor((e - g.westM) / g.cellM);
    const row = Math.floor((g.northM - n) / g.cellM);
    if (col < 0 || row < 0 || col >= g.cols || row >= g.rows) return NaN;
    const v = data[row * g.cols + col];
    return v < 0 || !Number.isFinite(v) ? NaN : v;
  };
}

export type UkvGridSpec = {
  xs: ArrayLike<number>; // projection_x_coordinate, ascending, evenly spaced (metres)
  ys: ArrayLike<number>; // projection_y_coordinate, ascending, row 0 = south
  laea: Laea;
};

// UKV 2 km model field on its Lambert azimuthal equal-area grid, bilinear between cell centres.
export function ukvSampler(data: ArrayLike<number>, g: UkvGridSpec) {
  const nx = g.xs.length;
  const ny = g.ys.length;
  const x0 = g.xs[0];
  const y0 = g.ys[0];
  const dx = (g.xs[nx - 1] - x0) / (nx - 1);
  const dy = (g.ys[ny - 1] - y0) / (ny - 1);
  return (lon: number, lat: number): number => {
    const [x, y] = g.laea.forward(lon, lat);
    const fi = (x - x0) / dx;
    const fj = (y - y0) / dy;
    if (fi < 0 || fj < 0 || fi > nx - 1 || fj > ny - 1) return NaN;
    const i = Math.min(Math.floor(fi), nx - 2);
    const j = Math.min(Math.floor(fj), ny - 2);
    const tx = fi - i;
    const ty = fj - j;
    const a = data[j * nx + i];
    const b = data[j * nx + i + 1];
    const c = data[(j + 1) * nx + i];
    const d = data[(j + 1) * nx + i + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
}

// ---- Colour ramps. Each writes RGBA for one value; NaN stays fully transparent. ----

export type Colourer = (v: number, out: Uint8Array, o: number) => void;

type Stop = readonly [value: number, r: number, g: number, b: number, a: number];

function ramp(stops: readonly Stop[]): Colourer {
  return (v, out, o) => {
    if (!(v >= stops[0][0])) return; // NaN or below the first stop: transparent
    let k = 1;
    while (k < stops.length - 1 && v > stops[k][0]) k++;
    const lo = stops[k - 1];
    const hi = stops[k];
    const t = Math.min(1, Math.max(0, (v - lo[0]) / (hi[0] - lo[0])));
    out[o] = lo[1] + (hi[1] - lo[1]) * t;
    out[o + 1] = lo[2] + (hi[2] - lo[2]) * t;
    out[o + 2] = lo[3] + (hi[3] - lo[3]) * t;
    out[o + 3] = (lo[4] + (hi[4] - lo[4]) * t) * 255;
  };
}

// Rain rate in mm/h. Light rain is pale and see-through, heavy rain is strong red to magenta.
export const RADAR_STOPS: readonly Stop[] = [
  [0.1, 150, 205, 255, 0.4],
  [0.5, 80, 160, 255, 0.62],
  [1, 40, 110, 245, 0.75],
  [2, 30, 175, 85, 0.82],
  [4, 245, 230, 60, 0.88],
  [8, 245, 150, 30, 0.9],
  [16, 232, 56, 31, 0.92],
  [32, 190, 25, 160, 0.94],
  [64, 255, 255, 255, 0.95],
];
export const radarColour: Colourer = ramp(RADAR_STOPS);

// Fog fraction 0..1 (model). Milky grey-white, more opaque as the fraction rises.
export const fogColour: Colourer = ramp([
  [0.04, 226, 232, 238, 0],
  [0.2, 226, 232, 238, 0.35],
  [1, 236, 240, 245, 0.88],
]);

// ---- Packed data pictures for 3D layers ----
// The browser colours these itself, so each picture carries raw fractions: one 8-bit level per
// colour channel (red, green, blue), alpha always 255. Three levels per picture.

export type PixelMap = { fi: Float32Array; fj: Float32Array; nx: number; ny: number };

// Where each overlay pixel falls on the model grid, as fractional column and row. NaN outside the grid.
// Computed once per grid and reused for every level, because the projection is the costly part.
export function ukvPixelMap(grid: OverlayGrid, g: UkvGridSpec): PixelMap {
  const nx = g.xs.length;
  const ny = g.ys.length;
  const x0 = g.xs[0];
  const y0 = g.ys[0];
  const dx = (g.xs[nx - 1] - x0) / (nx - 1);
  const dy = (g.ys[ny - 1] - y0) / (ny - 1);
  const fi = new Float32Array(grid.width * grid.height).fill(NaN);
  const fj = new Float32Array(grid.width * grid.height).fill(NaN);
  for (let j = 0; j < grid.height; j++) {
    for (let i = 0; i < grid.width; i++) {
      const [x, y] = g.laea.forward(grid.lons[i], grid.lats[j]);
      const ci = (x - x0) / dx;
      const cj = (y - y0) / dy;
      if (ci < 0 || cj < 0 || ci > nx - 1 || cj > ny - 1) continue;
      fi[j * grid.width + i] = ci;
      fj[j * grid.width + i] = cj;
    }
  }
  return { fi, fj, nx, ny };
}

export function bilinearAt(data: ArrayLike<number>, m: PixelMap, p: number): number {
  const ci = m.fi[p];
  if (Number.isNaN(ci)) return NaN;
  const cj = m.fj[p];
  const i = Math.min(Math.floor(ci), m.nx - 2);
  const j = Math.min(Math.floor(cj), m.ny - 2);
  const tx = ci - i;
  const ty = cj - j;
  const a = data[j * m.nx + i];
  const b = data[j * m.nx + i + 1];
  const c = data[(j + 1) * m.nx + i];
  const d = data[(j + 1) * m.nx + i + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

// Up to three fields (0..1) into the red, green and blue channels. Missing fields stay 0.
export function packFractions(grid: OverlayGrid, m: PixelMap, fields: readonly ArrayLike<number>[]): Uint8Array {
  if (fields.length > 3) throw new Error("a packed picture holds at most three levels");
  const rgba = new Uint8Array(grid.width * grid.height * 4);
  for (let p = 0; p < grid.width * grid.height; p++) {
    for (let c = 0; c < fields.length; c++) {
      const v = bilinearAt(fields[c], m, p);
      // 5 bits is plenty for a cloud fraction and shrinks the PNG a lot. 1.0 maps to 255 exactly.
      rgba[p * 4 + c] = Number.isFinite(v) ? Math.min(255, Math.round(Math.min(1, Math.max(0, v)) * 31) * 8 + (v >= 1 ? 7 : 0)) : 0;
    }
    rgba[p * 4 + 3] = 255;
  }
  return rgba;
}

export function renderOverlay(grid: OverlayGrid, sample: (lon: number, lat: number) => number, colour: Colourer) {
  const rgba = new Uint8Array(grid.width * grid.height * 4);
  for (let j = 0; j < grid.height; j++) {
    const lat = grid.lats[j];
    for (let i = 0; i < grid.width; i++) {
      colour(sample(grid.lons[i], lat), rgba, (j * grid.width + i) * 4);
    }
  }
  return rgba;
}
