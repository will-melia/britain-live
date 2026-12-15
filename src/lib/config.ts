// Keep the style URL in config so the tile provider can be swapped or self-hosted.
export const MAP_STYLE_URL =
  process.env.NEXT_PUBLIC_MAP_STYLE_URL ?? "https://tiles.openfreemap.org/styles/liberty";

// Great Britain and Northern Ireland, Scilly to Shetland: [west, south, east, north].
export const UK_BOUNDS: [number, number, number, number] = [-8.7, 49.8, 1.9, 60.9];

export const LICENCE_CHECKED = "2026-12-15";

// Always visible, whatever the map shows. Full text per feed: THIRD_PARTY_NOTICES.md.
export const MAP_ATTRIBUTION =
  "Map: OpenFreeMap, OpenMapTiles, data from OpenStreetMap contributors (ODbL)";

// Terrain elevation tiles (Terrarium encoding, 512px). Browser loads them directly.
export const TERRAIN_TILEJSON_URL = "https://tiles.mapterhorn.com/tilejson.json";
// "© Mapterhorn" is added automatically from the tilejson; this adds the UK LiDAR sources.
export const TERRAIN_ATTRIBUTION = "UK terrain: Environment Agency, Scottish Government, Welsh Government (OGL)";

export const MAP_PITCH = 55;
export const MAP_MAX_PITCH = 75;
