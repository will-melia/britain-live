import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";

// The look of the sea: seabed depth shading, moving wave texture and a shallows line along the coast.
// Everything is drawn in the browser from the map tiles plus one bundled picture. No feed.

const SEA = "#5597c9";
const INLAND = "#74abd6";

// public/ocean-depth.png, baked from NOAA ETOPO 2022 by scripts/bake-ocean-depth.py.
// Corners must match WEST, EAST, SOUTH, NORTH there.
const DEPTH_CORNERS: [[number, number], [number, number], [number, number], [number, number]] = [
  [-28, 66], [16, 66], [16, 42], [-28, 42],
];

const IS_OCEAN: ExpressionSpecification = ["==", ["get", "class"], "ocean"];

const FRAME_MS = 125;
const LOOP_MS = 9000;
const FRAMES = LOOP_MS / FRAME_MS;
const WIND = -0.7; // radians in image space: waves travel towards the north-east

type Wave = { kx: number; ky: number; amp: number; phase: number; cycles: number };

// Small seeded generator, so the sea looks the same on every visit.
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

// Waves with a whole number of crests across the tile, so the tile repeats without a seam, and a
// whole number of cycles per loop, so the animation repeats without a jump.
function makeWaves(next: () => number, count: number, minK: number, maxK: number): Wave[] {
  const waves: Wave[] = [];
  while (waves.length < count) {
    const k = minK + (maxK - minK) * next();
    const angle = WIND + (next() - 0.5) * 1.8;
    const kx = Math.round(k * Math.cos(angle));
    const ky = Math.round(k * Math.sin(angle));
    const length = Math.hypot(kx, ky);
    if (!length) continue;
    waves.push({ kx, ky, amp: 1 / length, phase: next() * 2 * Math.PI, cycles: Math.max(1, Math.round(Math.sqrt(length) * 0.7)) });
  }
  return waves;
}

/** A square, seamless, moving water texture: light on one face of each wave, dark on the other. */
export class WaveImage {
  width: number;
  height: number;
  data: Uint8Array;
  private waves: Wave[];
  private strength: number;
  private sin: Float32Array[] = [];
  private cos: Float32Array[] = [];
  private field: Float32Array;
  private norm: number;
  private frames: Uint8Array[] = [];

  constructor(size: number, seed: number, minK: number, maxK: number, strength: number) {
    const next = random(seed);
    const waves = makeWaves(next, 36, minK, maxK);
    this.waves = waves;
    this.strength = strength;
    this.width = this.height = size;
    this.data = new Uint8Array(size * size * 4);
    this.field = new Float32Array(size * size);

    // Bend the crests with slow, tile-sized ripples, so they do not run in straight rows.
    const bend = [0, 1, 2, 3].map(() => ({
      kx: Math.round(next() * 4 - 2) || 1,
      ky: Math.round(next() * 4 - 2) || 2,
      phase: next() * 2 * Math.PI,
    }));
    const warp = (x: number, y: number, i: number) =>
      0.014 * size * Math.sin((2 * Math.PI * (bend[i].kx * x + bend[i].ky * y)) / size + bend[i].phase);
    const u = new Float32Array(size * size);
    const v = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        u[y * size + x] = x + warp(x, y, 0) + warp(x, y, 1);
        v[y * size + x] = y + warp(x, y, 2) + warp(x, y, 3);
      }
    }

    // Slope along the wind, per wave. It never changes, so it is worked out once.
    const slope = waves.map((w) => w.amp * (w.kx * Math.cos(WIND) + w.ky * Math.sin(WIND)));
    this.norm = 1 / Math.sqrt(slope.reduce((sum, value) => sum + (value * value) / 2, 0));
    waves.forEach((w, i) => {
      const s = new Float32Array(size * size);
      const c = new Float32Array(size * size);
      for (let p = 0; p < s.length; p++) {
        const a = (2 * Math.PI * (w.kx * u[p] + w.ky * v[p])) / size + w.phase;
        s[p] = Math.sin(a) * slope[i];
        c[p] = Math.cos(a) * slope[i];
      }
      this.sin.push(s);
      this.cos.push(c);
    });
    this.draw(0);
  }

  /** Puts the frame for this moment in `data`. Each frame is worked out once, then replayed. */
  draw(time: number) {
    const index = Math.floor((time % LOOP_MS) / FRAME_MS) % FRAMES;
    const saved = this.frames[index];
    if (saved) {
      this.data.set(saved);
      return;
    }
    const { field, data } = this;
    field.fill(0);
    this.waves.forEach((w, i) => {
      // cos(a - wt), expanded so only two multiplications per pixel are needed.
      const wt = (2 * Math.PI * w.cycles * index) / FRAMES;
      const ct = Math.cos(wt);
      const st = Math.sin(wt);
      const s = this.sin[i];
      const c = this.cos[i];
      for (let p = 0; p < field.length; p++) field[p] += c[p] * ct + s[p] * st;
    });
    for (let p = 0; p < field.length; p++) {
      const v = field[p] * this.norm;
      const lit = v > 0;
      // Flat water stays clear; the steep faces catch the light.
      const alpha = Math.min(1, Math.abs(v) / 2.4) ** 1.6 * (lit ? 1.35 : 1) * this.strength;
      const o = p * 4;
      data[o] = lit ? 214 : 8;
      data[o + 1] = lit ? 240 : 40;
      data[o + 2] = lit ? 255 : 90;
      data[o + 3] = Math.min(255, Math.round(alpha * 255));
    }
    this.frames[index] = data.slice();
  }
}

// The parts of MapLibre 6.22 used below. None of them is public.
type TerrainTile = {
  tileID: { key: string };
  releaseRTTStack(painter: unknown, stack: number): void;
};
type Internals = {
  painter: { renderToTexture?: { _coordsAscending?: Record<string, Record<string, unknown[]>> } }; // unset before the first frame
  style: {
    _layers: Record<string, unknown>;
    tileManagers: Record<string, { getTile(coord: unknown): { getBucket(layer: unknown): unknown } | undefined }>;
  };
  terrain?: { tileManager: { getRenderableTiles(): TerrainTile[] } } | null;
};

/**
 * With 3D terrain the ground is cached as textures, and MapLibre does not notice that a pattern
 * image changed. So drop the cached texture of each ground tile that has sea in it. Only the first
 * group of layers (up to the sea) is dropped: the split layer keeps roads and the rest cached.
 */
function redrawSea(map: MapLibreMap, tiles: TerrainTile[]) {
  const { painter } = map as unknown as Internals;
  for (const tile of tiles) tile.releaseRTTStack(painter, 0);
  map.triggerRepaint();
}

/** The ground tiles in view that have sea in them. */
function seaTiles(map: MapLibreMap): TerrainTile[] {
  const { painter, style, terrain } = map as unknown as Internals;
  const under = painter.renderToTexture?._coordsAscending?.openmaptiles;
  const sea = style._layers["ocean-swell"];
  return (terrain?.tileManager.getRenderableTiles() ?? []).filter((tile) =>
    under?.[tile.tileID.key]?.some((c) => style.tileManagers.openmaptiles.getTile(c)?.getBucket(sea)),
  );
}

/** Adds the sea layers just above the style's water fill. Returns a function that stops the motion. */
export function addOcean(map: MapLibreMap): () => void {
  if (!map.getLayer("water")) return () => {};
  const layers = map.getStyle().layers;
  const above = layers[layers.findIndex((l) => l.id === "water") + 1]?.id;

  map.setPaintProperty("water", "fill-color", ["case", IS_OCEAN, SEA, INLAND]);
  for (const id of ["waterway_river", "waterway_other", "waterway_tunnel"]) {
    if (map.getLayer(id)) map.setPaintProperty(id, "line-color", INLAND);
  }

  const water = { source: "openmaptiles", "source-layer": "water" };
  map.addSource("ocean-depth", { type: "image", url: "/ocean-depth.png", coordinates: DEPTH_CORNERS });
  map.addLayer(
    {
      id: "ocean-depth",
      type: "raster",
      source: "ocean-depth",
      paint: {
        "raster-opacity": ["interpolate", ["linear"], ["zoom"], 9, 1, 13, 0.6],
        "raster-fade-duration": 0,
      },
    },
    above,
  );

  // Pale water along the shore. Offset inwards so it lies on the sea, not on the beach.
  map.addLayer(
    {
      ...water,
      id: "ocean-shore",
      type: "line",
      filter: IS_OCEAN,
      layout: { "line-join": "round" },
      paint: {
        "line-color": "#a9e4e6",
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 5, 0.35, 10, 0.55],
        "line-width": ["interpolate", ["linear"], ["zoom"], 5, 1.5, 10, 7, 16, 18],
        "line-blur": ["interpolate", ["linear"], ["zoom"], 5, 1.5, 10, 7, 16, 18],
        "line-offset": ["interpolate", ["linear"], ["zoom"], 5, 0.5, 10, 3, 16, 8],
      },
    },
    above,
  );

  // Two tiles of different sizes, so the repeat of one does not line up with the other.
  const images: [string, WaveImage, number][] = [
    ["ocean-swell", new WaveImage(256, 7, 3, 12, 0.26), 0.75],
    ["ocean-ripple", new WaveImage(192, 23, 8, 22, 0.2), 1],
  ];
  for (const [id, image, pixelRatio] of images) {
    map.addImage(id, image, { pixelRatio });
    map.addLayer({ ...water, id, type: "fill", filter: IS_OCEAN, paint: { "fill-pattern": id, "fill-antialias": false } }, above);
  }

  // Draws nothing. A custom layer is not draped on the terrain, so it ends the first cached group. The terrain is
  // then drawn once more over the whole screen every frame, so the split is there only while there is sea to move.
  map.addLayer({ id: "ocean-split", type: "custom", render: () => {} }, above);
  let split = true;
  const setSplit = (on: boolean) => {
    if (on === split) return;
    split = on;
    map.setLayoutProperty("ocean-split", "visibility", on ? "visible" : "none");
  };

  // Motion costs a map redraw per frame, so it runs only while sea is on screen.
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    setSplit(false);
    return () => {};
  }
  const timer = setInterval(() => {
    if (document.hidden || map.isMoving()) return;
    const tiles = seaTiles(map);
    // The split has to have been drawn once before its picture alone can be dropped: motion starts next tick.
    const starting = !split;
    setSplit(tiles.length > 0);
    if (starting || !tiles.length) return;
    for (const [id, image] of images) {
      image.draw(performance.now());
      map.updateImage(id, image);
    }
    redrawSea(map, tiles);
  }, FRAME_MS);
  return () => clearInterval(timer);
}
