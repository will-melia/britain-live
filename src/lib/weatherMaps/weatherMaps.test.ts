import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import { encodePng } from "./png.ts";
import { latToMercY, lonLatToBng, makeLaea, mercYToLat } from "./projections.ts";
import {
  packFractions,
  ukvPixelMap,
  fogColour,
  overlayGrid,
  radarColour,
  radarSampler,
  renderOverlay,
  ukvSampler,
} from "./render.ts";

const UKV = { lon0: -2.5, lat0: 54.9, a: 6378137, b: 6356752.314140356 };

test("British National Grid matches the Ordnance Survey worked example", () => {
  // OS "A guide to coordinate systems in Great Britain": 52°39'27.2531"N, 1°43'4.5177"E
  const lat = 52 + 39 / 60 + 27.2531 / 3600;
  const lon = 1 + 43 / 60 + 4.5177 / 3600;
  const [e, n] = lonLatToBng(lon, lat);
  assert.ok(Math.abs(e - 651409.903) < 1, `easting ${e}`);
  assert.ok(Math.abs(n - 313177.27) < 1, `northing ${n}`);
});

test("British National Grid true origin is 400000, -100000", () => {
  const [e, n] = lonLatToBng(-2, 49);
  assert.ok(Math.abs(e - 400000) < 0.01 && Math.abs(n + 100000) < 0.01);
});

test("UKV Lambert azimuthal equal-area: origin maps to 0,0 and the inverse round-trips", () => {
  const laea = makeLaea(UKV);
  const [x0, y0] = laea.forward(-2.5, 54.9);
  assert.ok(Math.abs(x0) < 1e-6 && Math.abs(y0) < 1e-6);
  for (const [lon, lat] of [[-5.7, 50.1], [1.7, 52.9], [-6.2, 58.6], [-0.12, 51.5]]) {
    const [x, y] = laea.forward(lon, lat);
    const [lon2, lat2] = laea.inverse(x, y);
    assert.ok(Math.abs(lon2 - lon) < 1e-7 && Math.abs(lat2 - lat) < 1e-7, `${lon},${lat} -> ${lon2},${lat2}`);
  }
  // Grid corners from the real file (x -1158000..924000, y -1036000..902000) must fall over the UK area.
  const [lonSw, latSw] = laea.inverse(-1158000, -1036000);
  const [lonNe, latNe] = laea.inverse(924000, 902000);
  assert.ok(lonSw < -9 && latSw < 49 && lonNe > 3 && latNe > 61, `${lonSw},${latSw} ${lonNe},${latNe}`);
});

test("web mercator helpers round-trip", () => {
  for (const lat of [49, 55.5, 60.8]) assert.ok(Math.abs(mercYToLat(latToMercY(lat)) - lat) < 1e-9);
});

// Decode just enough of our own PNGs (filters 0 and 1) to check a round trip.
function decodePng(png: Buffer) {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const idatLen = png.readUInt32BE(33);
  assert.equal(png.toString("ascii", 37, 41), "IDAT");
  const raw = inflateSync(png.subarray(41, 41 + idatLen));
  const stride = width * 4;
  const out = new Uint8Array(stride * height);
  const filters: number[] = [];
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    filters.push(f);
    for (let i = 0; i < stride; i++) {
      const b = raw[y * (stride + 1) + 1 + i];
      out[y * stride + i] = f === 1 ? (b + (i >= 4 ? out[y * stride + i - 4] : 0)) & 0xff : b;
    }
  }
  return { width, height, out, filters };
}

test("PNG encoder writes a valid RGBA image", () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 9, 9, 9, 9]);
  const png = encodePng(2, 2, rgba);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.toString("ascii", png.length - 8, png.length - 4), "IEND");
  const d = decodePng(png);
  assert.equal(d.width, 2);
  assert.equal(d.height, 2);
  assert.deepEqual([...d.out], [...rgba]);
  assert.throws(() => encodePng(2, 2, new Uint8Array(3)));
});

test("PNG encoder picks the Sub filter for smooth rows and round-trips them", () => {
  const smooth = new Uint8Array(4 * 4);
  for (let i = 0; i < 4; i++) smooth.set([10 + 2 * i, 10 + 2 * i, 10 + 2 * i, 255], i * 4);
  const d = decodePng(encodePng(4, 1, smooth));
  assert.deepEqual(d.filters, [1]);
  assert.deepEqual([...d.out], [...smooth]);
});

test("overlay grid is linear in web mercator and covers the box", () => {
  const g = overlayGrid();
  assert.equal(g.lons.length, g.width);
  assert.equal(g.lats.length, g.height);
  assert.ok(g.lats[0] < 61.5 && g.lats[0] > 61.4 && g.lats[g.height - 1] > 49 && g.lats[g.height - 1] < 49.1);
  const steps = [0, 1, 2, 500, g.height - 2].map((j) => latToMercY(g.lats[j]) - latToMercY(g.lats[j + 1]));
  for (const s of steps) assert.ok(Math.abs(s - steps[0]) < 1e-3, "rows are evenly spaced in mercator");
  // Pixels come out roughly square on the ground at the middle of the UK.
  const mPerPxX = ((g.lons[1] - g.lons[0]) * Math.PI * 6378137) / 180;
  const mPerPxY = latToMercY(g.lats[0]) - latToMercY(g.lats[1]);
  assert.ok(Math.abs(mPerPxX - mPerPxY) < 1);
  assert.equal(g.coordinates[0][0], -11.5);
});

test("radar sampler finds the right 1 km cell", () => {
  const grid = { cols: 1725, rows: 2175, cellM: 1000, westM: -405000, northM: 1550000 };
  const data = new Float32Array(grid.cols * grid.rows).fill(-1);
  const lon = -0.1276;
  const lat = 51.5074; // central London
  const [e, n] = lonLatToBng(lon, lat);
  const col = Math.floor((e - grid.westM) / 1000);
  const row = Math.floor((grid.northM - n) / 1000);
  data[row * grid.cols + col] = 7.5;
  for (const k of [1, 2, 3]) data[row * grid.cols + col + k] = 0; // dry, but covered by radar
  const sample = radarSampler(data, grid);
  assert.equal(sample(lon, lat), 7.5);
  assert.equal(sample(lon + 0.02, lat), 0);
  assert.ok(Number.isNaN(sample(lon, lat + 1)), "no radar coverage is NaN");
  assert.ok(Number.isNaN(sample(-30, 50)), "outside the grid is NaN");
});

test("model sampler interpolates between cell centres and is NaN outside the grid", () => {
  const laea = makeLaea(UKV);
  const xs = Float32Array.from({ length: 5 }, (_, i) => -4000 + i * 2000);
  const ys = Float32Array.from({ length: 5 }, (_, j) => -4000 + j * 2000);
  const data = Float32Array.from({ length: 25 }, (_, k) => (k % 5) * 0.25); // rises west to east: 0..1
  const sample = ukvSampler(data, { xs, ys, laea });
  const at = (x: number, y: number) => {
    const [lon, lat] = laea.inverse(x, y);
    return sample(lon, lat);
  };
  assert.ok(Math.abs(at(-3990, 0) - 0.00125) < 1e-4);
  assert.ok(Math.abs(at(0, 0) - 0.5) < 1e-6);
  assert.ok(Math.abs(at(1000, -1500) - 0.625) < 1e-6);
  assert.ok(Number.isNaN(at(6000, 0)));
});

test("colour ramps: no data and dry are see-through, heavy values are strong", () => {
  const px = (fn: (v: number, o: Uint8Array, i: number) => void, v: number) => {
    const out = new Uint8Array(4);
    fn(v, out, 0);
    return [...out];
  };
  assert.equal(px(radarColour, NaN)[3], 0);
  assert.equal(px(radarColour, 0)[3], 0);
  assert.equal(px(radarColour, 0.05)[3], 0);
  assert.ok(px(radarColour, 0.2)[3] > 80);
  assert.ok(px(radarColour, 20)[3] > 200);
  assert.ok(px(radarColour, 500)[3] > 200, "values past the last stop stay opaque");
  assert.equal(px(fogColour, 0.01)[3], 0);
  assert.ok(px(fogColour, 1)[3] > 200);
});

test("renderOverlay leaves NaN pixels transparent", () => {
  const g = overlayGrid({ west: -3, east: -2, south: 54, north: 55, widthPx: 10 });
  const rgba = renderOverlay(g, (lon) => (lon < -2.5 ? NaN : 10), radarColour);
  assert.equal(rgba.length, g.width * g.height * 4);
  assert.equal(rgba[3], 0); // top-left, west half
  assert.ok(rgba[(g.width - 1) * 4 + 3] > 0); // top-right, east half
});

test("packed cloud pictures carry one level per colour channel", () => {
  const laea = makeLaea(UKV);
  const xs = Float32Array.from({ length: 4 }, (_, i) => -3000 + i * 2000);
  const ys = Float32Array.from({ length: 4 }, (_, j) => -3000 + j * 2000);
  const spec = { xs, ys, laea };
  // A tiny picture box around the grid centre.
  const [lonW, latS] = laea.inverse(-2500, -2500);
  const [lonE, latN] = laea.inverse(2500, 2500);
  const grid = overlayGrid({ west: lonW, east: lonE, south: latS, north: latN, widthPx: 8 });
  const map = ukvPixelMap(grid, spec);
  const flat = (v: number) => new Float32Array(16).fill(v);
  const rgba = packFractions(grid, map, [flat(0), flat(0.5), flat(1)]);
  const p = (grid.width * 3 + 3) * 4; // a pixel well inside the grid
  assert.equal(rgba[p], 0);
  assert.ok(Math.abs(rgba[p + 1] / 255 - 0.5) < 0.02, `green ${rgba[p + 1]}`);
  assert.equal(rgba[p + 2], 255);
  assert.equal(rgba[p + 3], 255);
  assert.throws(() => packFractions(grid, map, [flat(0), flat(0), flat(0), flat(0)]));
});
