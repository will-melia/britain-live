import type { ExpressionSpecification, Map as MapLibreMap } from "maplibre-gl";
import { VERTICAL_SCALE } from "@/lib/config";

// Textured buildings, drawn on the OpenFreeMap building tiles we already load, so they cover the whole
// UK with no extra feed. The tiles carry only height and colour, so the look comes from those two.
// The colour is OSM building:colour, or a fixed colour OpenMapTiles assigns to building:material
// (for example #5a81a0 means glass).

const FLAT = "building-3d"; // the style's own layer, replaced by the two below
const WALLS = "building-walls";
export const ROOFS = "building-roofs";

// Not higher than the style's own building layer. In a tilted view the far tiles are a zoom level or two
// below the map's, and a layer is only built for a tile at or above its minzoom.
const FACADE_MIN_ZOOM = 14;
const SIZE = 128; // image pixels, must be a power of two
const CELLS = 4; // windows across and floors up in one image
// Screen size of one wall image. Sets how big windows look.
const DISPLAY_PX = 48;
const ID = "bt|";

type Kind = "house" | "mid" | "block" | "glass" | "plain";

const height: ExpressionSpecification = ["coalesce", ["get", "render_height"], 5];
// Neighbouring buildings of different heights get different materials.
const variant: ExpressionSpecification = ["%", height, 4];

const pick = (colours: string[]): ExpressionSpecification => [
  "match", variant, 0, colours[0], 1, colours[1], 2, colours[2], colours[3],
];

const bottom: ExpressionSpecification = ["coalesce", ["get", "render_min_height"], 0];

const kind: ExpressionSpecification = [
  "case",
  // Small raised pieces (spires, roof features, walkways) get no windows.
  ["all", [">", bottom, 0], ["<", ["-", height, bottom], 6]], "plain",
  ["==", ["get", "colour"], "#5a81a0"], "glass",
  ["<=", height, 12], "house",
  ["<=", height, 28], "mid",
  ["<=", height, 70], "block",
  "glass",
];

// The fixed colours OpenMapTiles assigns to materials (brick, stone, glass...), used as they are.
const MATERIALS = ["#bd8161", "#b4a995", "#d3c2b0", "#b7b1a6", "#dadbdb", "#6a7880", "#d48741", "#9d8b75", "#5a81a0"];

// Hand-tagged colours come in hundreds of shades, and each needs its own wall images. Round them.
const channel = (i: number): ExpressionSpecification => ["*", 51, ["round", ["/", ["at", i, ["var", "c"]], 51]]];
const tagColour: ExpressionSpecification = [
  "match",
  ["get", "colour"],
  MATERIALS,
  ["get", "colour"],
  [
    "let", "c", ["to-rgba", ["to-color", ["get", "colour"], "#c4b59c"]],
    ["concat", "rgb(", channel(0), ",", channel(1), ",", channel(2), ")"],
  ],
];

const wallColour: ExpressionSpecification = [
  "case",
  ["has", "colour"], tagColour,
  // Most houses have no height data and fall on the second colour, so that one is red brick.
  ["<=", height, 12], pick(["#bf9a6c", "#a8604a", "#ddd5c3", "#96533f"]),
  ["<=", height, 28], pick(["#b47f58", "#cdbf9f", "#9f5f48", "#d8d1c2"]),
  ["<=", height, 70], pick(["#bcb7ad", "#d0c6b0", "#a19e98", "#ab866d"]),
  pick(["#5a7f9c", "#6d8a99", "#4f6b85", "#7f9498"]),
];

const roofColour: ExpressionSpecification = [
  "case",
  ["<=", height, 12], pick(["#7d4d3e", "#585d68", "#8f604b", "#6d7075"]),
  ["<=", height, 70], pick(["#7b7973", "#8d8a82", "#696b6e", "#948e83"]),
  "#4b5b69",
];

// One image per building look, at every zoom. Switching images by zoom inside this expression left some
// walls undrawn (MapLibre 6.22), so it does not depend on zoom.
const wallPattern: ExpressionSpecification = ["concat", ID, kind, "|", wallColour];

// Window position and size inside one 32px cell: [x, y, width, height].
const WINDOW: Record<Kind, [number, number, number, number]> = {
  house: [10, 9, 12, 15],
  mid: [8, 7, 16, 19],
  block: [2, 9, 28, 15],
  glass: [1, 1, 30, 29],
  plain: [0, 0, 0, 0],
};

// Same answer every time for one image and window, so lights do not flicker between redraws.
function chance(seed: string, n: number): number {
  let h = 2166136261;
  for (const c of `${seed}:${n}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) / 4294967296;
}

function drawWall(id: string, dark: number): ImageData {
  const [, kindName, colour] = id.split("|");
  const k = (kindName in WINDOW ? kindName : "house") as Kind;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const fill = (style: string, x: number, y: number, w: number, h: number, alpha = 1) => {
    g.globalAlpha = alpha;
    g.fillStyle = style;
    g.fillRect(x, y, w, h);
  };

  fill(colour, 0, 0, SIZE, SIZE);
  // Tone down the brighter tagged colours so they sit with the rest.
  if (colour.startsWith("rgb")) fill("#b0a595", 0, 0, SIZE, SIZE, 0.3);

  // Brick courses and block joints.
  if (k === "house" || k === "mid") for (let y = 3; y < SIZE; y += 4) fill("#000", 0, y, SIZE, 1, 0.1);
  if (k === "block") for (let x = 0; x < SIZE; x += 32) fill("#000", x, 0, 1, SIZE, 0.18);

  const cell = SIZE / CELLS;
  const [wx, wy, ww, wh] = WINDOW[k];
  const windows: [number, number, number][] = [];
  for (let row = 0; row < (k === "plain" ? 0 : CELLS); row++) {
    fill("#000", 0, row * cell + cell - 2, SIZE, 2, 0.22); // floor line
    for (let col = 0; col < CELLS; col++) {
      const x = col * cell + wx;
      const y = row * cell + wy;
      windows.push([x, y, row * CELLS + col]);
      if (k !== "glass") fill("#f1ece0", x - 1, y - 1, ww + 2, wh + 3); // frame and sill
      fill(k === "glass" ? colour : "#34465a", x, y, ww, wh);
      fill("#cfe6ff", x, y, ww, Math.ceil(wh / 3), 0.28); // sky reflection
      fill(k === "glass" ? "#dbe9f2" : "#f1ece0", x + Math.floor(ww / 2), y, 1, wh, 0.8); // mullion
    }
  }

  if (dark > 0) {
    fill("#040a1c", 0, 0, SIZE, SIZE, 0.86 * dark);
    for (const [x, y, n] of windows) {
      const r = chance(id, n);
      if (r < 0.38) fill(r < 0.08 ? "#cfe4ff" : "#ffd27a", x, y, ww, wh, dark);
    }
  }
  g.globalAlpha = 1;
  return g.getImageData(0, 0, SIZE, SIZE);
}

// Redrawing every image is not free, so darkness moves in steps.
const step = (d: number) => Math.round(d * 10) / 10;
const darkness = new WeakMap<MapLibreMap, number>();
const drawn = new WeakMap<MapLibreMap, Set<string>>();

export function setFacadeDarkness(map: MapLibreMap, dark: number) {
  const d = step(dark);
  if (d === (darkness.get(map) ?? 0)) return;
  darkness.set(map, d);
  for (const id of drawn.get(map) ?? []) map.updateImage(id, drawWall(id, d));
}

export function addBuildingTextures(map: MapLibreMap) {
  const layers = map.getStyle().layers ?? [];
  const at = layers.findIndex((l) => l.id === FLAT);
  if (at < 0) return;
  const above = layers[at + 1]?.id;
  const filter = map.getFilter(FLAT);
  const images = new Set<string>();
  drawn.set(map, images);

  map.setMissingStyleImageResolver(async (id) => {
    if (!id.startsWith(ID) || map.hasImage(id)) return;
    map.addImage(id, drawWall(id, darkness.get(map) ?? 0), { pixelRatio: SIZE / DISPLAY_PX });
    images.add(id);
  });

  const source = { type: "fill-extrusion" as const, source: "openmaptiles", "source-layer": "building" };
  // Stretched the same as on the flat layer.
  const top: ExpressionSpecification = ["*", VERTICAL_SCALE, ["coalesce", ["get", "render_height"], 0]];
  const base: ExpressionSpecification = ["*", VERTICAL_SCALE, bottom];

  map.addLayer(
    {
      ...source,
      id: WALLS,
      minzoom: FACADE_MIN_ZOOM,
      ...(filter ? { filter } : {}),
      paint: {
        "fill-extrusion-pattern": wallPattern,
        "fill-extrusion-height": top,
        "fill-extrusion-base": base,
        "fill-extrusion-vertical-gradient": true,
      },
    },
    above,
  );
  // The wall pattern also lands on the roof, so a thin plain slab covers it.
  map.addLayer(
    {
      ...source,
      id: ROOFS,
      minzoom: FACADE_MIN_ZOOM,
      ...(filter ? { filter } : {}),
      paint: {
        "fill-extrusion-color": roofColour,
        "fill-extrusion-base": top,
        "fill-extrusion-height": ["+", top, 0.6],
        "fill-extrusion-vertical-gradient": false,
      },
    },
    above,
  );
  map.setLayoutProperty(FLAT, "visibility", "none");
}
