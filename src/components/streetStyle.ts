import { ONEWAY_DRAW_WIDTH } from "@/lib/trafficNetwork";
import type { ExpressionSpecification, FilterSpecification, Map as MapLibreMap } from "maplibre-gl";

// Street-level look: grey pavement around buildings, real-width tarmac roads, and buildings that hide
// the road and shop labels behind them. Drawn from the OpenFreeMap tiles we already load.

// From this zoom the style's own road lines give way to tarmac.
const ROAD_ZOOM = 14;
// In a tilted view the far tiles are a level or two below the map's zoom, and a layer is only built for a
// tile at or above its minzoom. So the road layers start lower and stay invisible until ROAD_ZOOM.
const BUILD_ZOOM = 12;
const PAVEMENT_GROUND = "#b9b6ae";
const PAVEMENT_EDGE = "#d8d4ca";
const TARMAC = "#55585e";
// Pixels per real metre at zoom 15 in Britain. It doubles with each zoom level.
const PX_PER_M_Z15 = 0.68;

// The style's POI layers keep only places people steer by, so no shops, cafes or bus stops.
const LANDMARKS = [
  "museum", "art_gallery", "attraction", "castle", "monument", "place_of_worship", "stadium",
  "theatre", "cinema", "hospital", "college", "library", "town_hall", "zoo",
];
const POI_CLASSES: Record<string, string[]> = {
  poi_r1: LANDMARKS,
  poi_r7: LANDMARKS,
  poi_r20: LANDMARKS,
  poi_transit: ["airport", "rail"],
};

const ROAD_CLASSES = ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "busway", "service"];
// The style's road lines that our tarmac replaces. Paths, tracks, rail and tunnels stay as they are.
const REPLACED = /^(road|bridge)_(motorway|motorway_link|link|minor|street|secondary_tertiary|trunk_primary)(_casing)?$/;

// Carriageway width in metres. The tiles carry no lane counts or widths, so it comes from the road type.
const carriageway: ExpressionSpecification = [
  "case",
  ["==", ["get", "ramp"], 1], 7,
  // One half of a dual carriageway is drawn at its own width, not the whole road's (shared with the bridge decks).
  ["all", ["!=", ["coalesce", ["get", "oneway"], 0], 0], ["match", ["get", "class"], ["motorway", "trunk", "primary"], true, false]],
  ["match", ["get", "class"], "motorway", ONEWAY_DRAW_WIDTH.motorway, "trunk", ONEWAY_DRAW_WIDTH.trunk, "primary", ONEWAY_DRAW_WIDTH.primary, 0],
  ["match", ["get", "class"], "motorway", 22, "trunk", 16, "primary", 13, "secondary", 11, "tertiary", 9, "service", 4, 7],
];
// Pavement (or hard shoulder) added across both sides, in metres.
const edges: ExpressionSpecification = ["match", ["get", "class"], ["motorway", "trunk"], 2, "service", 1.5, 4];
const casingWidth: ExpressionSpecification = ["+", carriageway, edges];

// Bigger roads draw over smaller ones at junctions.
const rank: ExpressionSpecification = ["match", ["get", "class"], "motorway", 6, "trunk", 5, "primary", 4, "secondary", 3, "tertiary", 2, "service", 0, 1];

const pixels = (metres: ExpressionSpecification): ExpressionSpecification => [
  "interpolate", ["exponential", 2], ["zoom"],
  14, ["*", metres, PX_PER_M_Z15 / 2],
  15, ["*", metres, PX_PER_M_Z15],
  20, ["*", metres, PX_PER_M_Z15 * 32],
];

const onBridge: ExpressionSpecification = ["==", ["get", "brunnel"], "bridge"];
const onGround: ExpressionSpecification = ["match", ["get", "brunnel"], ["bridge", "tunnel"], false, true];
const fromRoadZoom: ExpressionSpecification = ["step", ["zoom"], 0, ROAD_ZOOM, 1];
const isRoad: ExpressionSpecification = ["match", ["get", "class"], ROAD_CLASSES, true, false];

function addGround(map: MapLibreMap) {
  // A wide band around every building. Land-use shapes miss much of central London; buildings do not.
  // Under parks, grass and woods, so those stay green.
  map.addLayer(
    {
      id: "ground-built-up",
      type: "line",
      source: "openmaptiles",
      "source-layer": "building",
      minzoom: 13,
      layout: { "line-join": "round" },
      paint: {
        "line-color": PAVEMENT_GROUND,
        "line-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, 1],
        "line-width": ["interpolate", ["exponential", 2], ["zoom"], 13, 7, 20, 900],
      },
    },
    map.getLayer("park") ? "park" : undefined,
  );
}

// From this zoom the simulated traffic draws road bridges as raised 3D decks (trafficModelLayer.ts), so the
// flat bridge roads laid on the terrain, which dip into the valley or river under every bridge, are hidden
// there while it does. Same zoom as the cars (TRAFFIC_MIN_ZOOM).
export const BRIDGE_DECK_ZOOM = 16;
export const DECK_COLOURS = { tarmac: TARMAC, edge: PAVEMENT_EDGE };
// Pavement (or hard shoulder) across both sides of a road of this class, as `edges` draws it.
export const edgesM = (cls: string) => (cls === "motorway" || cls === "trunk" ? 2 : cls === "service" ? 1.5 : 4);
const BRIDGE_LAYERS = ["road_real_bridge_casing", "road_real_bridge"];
const centreFilter = (withBridges: boolean): FilterSpecification => [
  "all",
  ["match", ["get", "class"], ["trunk", "primary", "secondary", "tertiary"], true, false],
  ["match", ["get", "brunnel"], withBridges ? ["tunnel"] : ["tunnel", "bridge"], false, true],
  ["!=", ["get", "oneway"], 1],
];

export function setRaisedBridges(map: MapLibreMap, raised: boolean) {
  const opacity: ExpressionSpecification = raised ? ["step", ["zoom"], 0, ROAD_ZOOM, 1, BRIDGE_DECK_ZOOM, 0] : fromRoadZoom;
  for (const id of BRIDGE_LAYERS) if (map.getLayer(id)) map.setPaintProperty(id, "line-opacity", opacity);
  // The centre line goes on the deck instead (it starts at zoom 16 anyway).
  if (map.getLayer("road_real_centre")) map.setFilter("road_real_centre", centreFilter(!raised));
}

// Layer ids start with "road_" so the Roads toggle covers them.
function addRoads(map: MapLibreMap) {
  // Under the rail lines, so level crossings and rail bridges still show.
  const before = map.getLayer("road_major_rail") ? "road_major_rail" : undefined;
  const source = { type: "line" as const, source: "openmaptiles", "source-layer": "transportation", minzoom: BUILD_ZOOM };
  const layout = { "line-cap": "round" as const, "line-join": "round" as const, "line-sort-key": rank };
  // Ground roads first, then bridges on top of them.
  for (const [suffix, where] of [["", onGround], ["_bridge", onBridge]] as const) {
    const filter: FilterSpecification = ["all", isRoad, where];
    map.addLayer(
      { ...source, id: `road_real${suffix}_casing`, filter, layout, paint: { "line-color": PAVEMENT_EDGE, "line-width": pixels(casingWidth), "line-opacity": fromRoadZoom } },
      before,
    );
    map.addLayer(
      { ...source, id: `road_real${suffix}`, filter, layout, paint: { "line-color": TARMAC, "line-width": pixels(carriageway), "line-opacity": fromRoadZoom } },
      before,
    );
  }
  map.addLayer(
    {
      ...source,
      id: "road_real_centre",
      minzoom: ROAD_ZOOM,
      // Centre line on two-way main roads only; most side streets have none.
      filter: centreFilter(true),
      paint: {
        "line-color": "#e8e6df",
        "line-width": ["interpolate", ["exponential", 2], ["zoom"], 16, 0.8, 20, 4],
        "line-dasharray": [6, 6],
        "line-opacity": ["step", ["zoom"], 0, 16, 1],
      },
    },
    before,
  );
  for (const l of map.getStyle().layers ?? []) {
    if (REPLACED.test(l.id)) map.setLayerZoomRange(l.id, l.minzoom ?? 0, ROAD_ZOOM);
  }
}

function tidyLabels(map: MapLibreMap) {
  for (const [id, classes] of Object.entries(POI_CLASSES)) {
    if (!map.getLayer(id)) continue;
    const landmark: ExpressionSpecification = ["match", ["get", "class"], classes, true, false];
    const own = map.getFilter(id) as ExpressionSpecification | undefined;
    map.setFilter(id, own ? ["all", own, landmark] : landmark);
  }
  // The one-way arrows sit between ground layers, so MapLibre keeps the ground in two pictures and draws the
  // terrain twice over, every frame. Moved above the last of the ground, it takes one.
  for (const id of ["road_one_way_arrow", "road_one_way_arrow_opposite"]) {
    if (map.getLayer(id) && map.getLayer("waterway_line_label")) map.moveLayer(id, "waterway_line_label");
  }
  // Draw buildings after road, water and POI labels, so they hide the ones behind them.
  // Airport and place names come later in the style and stay on top.
  if (!map.getLayer("airport")) return;
  for (const id of ["building-3d", "building-walls", "building-roofs"]) {
    if (map.getLayer(id)) map.moveLayer(id, "airport");
  }
}

export function applyStreetStyle(map: MapLibreMap) {
  addGround(map);
  addRoads(map);
  tidyLabels(map);
}
