import type * as maplibregl from "maplibre-gl";

// With 3D terrain, MapLibre paints the ground layers into pictures, one per terrain tile, and reuses them. It also
// throws a tile's picture away whenever any source loads data over it, even one that only draws icons, which are
// never part of the picture. The moving trains and planes change their data several times a second, so the whole
// ground was repainted that often: in central London it cut the frame rate to a quarter or less.

// The layer types MapLibre paints into those pictures.
const GROUND = new Set(["background", "fill", "line", "raster", "hillshade", "color-relief"]);

/** Can new data in this source change the ground's picture? */
export function paintsGround(sourceId: string, layers: Iterable<{ type: string; source?: unknown }>): boolean {
  for (const layer of layers) if (layer.source === sourceId && GROUND.has(layer.type)) return true;
  return false;
}

type DataEvent = { dataType: string; sourceId?: string; tile?: unknown };
// MapLibre's own handler and layer list. Not public: if an update moves them, nothing is changed.
type Internals = {
  _handleTerrainDataEvent?: (event: DataEvent, terrainSourceId: string) => void;
  style?: { _layers?: Record<string, { type: string; source?: unknown }> };
};

/** Keeps the ground's pictures when the new data is only icons, circles, 3D buildings or models. */
export function keepGroundCache(map: maplibregl.Map) {
  const internals = map as unknown as Internals;
  const original = internals._handleTerrainDataEvent;
  if (!original) return;
  internals._handleTerrainDataEvent = (event, terrainSourceId) => {
    const layers = internals.style?._layers;
    const { dataType, sourceId, tile } = event;
    if (layers && dataType === "source" && tile && sourceId && sourceId !== terrainSourceId && !paintsGround(sourceId, Object.values(layers))) return;
    original.call(map, event, terrainSourceId);
  };
}
