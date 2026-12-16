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

// Terrain is drawn this many times taller than real.
export const TERRAIN_EXAGGERATION = 1.5;
// Buildings, planes and clouds are drawn this many times taller than real, above that ground.
export const VERTICAL_SCALE = 1.2;

// Users can tilt up to this far by hand.
export const MAP_MAX_PITCH = 75;

// Opening view: tilted over central London so the 3D buildings show at once.
export const START_VIEW = {
  center: [-0.1276, 51.5074] as [number, number],
  zoom: 15.2,
  pitch: 60,
  bearing: 0,
};

// Tilt follows zoom: flat when zoomed out (like Google Maps), easing to MAX_PITCH when close.
export const PITCH_FLAT_BELOW_ZOOM = 9;
export const PITCH_FULL_AT_ZOOM = 15;
export const MAX_PITCH = 60;

export function pitchForZoom(zoom: number): number {
  const t = (zoom - PITCH_FLAT_BELOW_ZOOM) / (PITCH_FULL_AT_ZOOM - PITCH_FLAT_BELOW_ZOOM);
  const clamped = Math.min(1, Math.max(0, t));
  const eased = clamped * clamped * (3 - 2 * clamped); // smoothstep
  return MAX_PITCH * eased;
}
