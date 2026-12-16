import { TERRAIN_EXAGGERATION, VERTICAL_SCALE } from "./config.ts";

// Where something flying at altM (metres above sea level) is drawn on the stretched map.
// groundDrawnM is the height the terrain is drawn at below it, exaggeration included. The ground keeps
// the terrain factor and the gap above it gets the same factor as buildings, so a plane stays above the
// mountain under it and in proportion to the buildings.
export function drawnHeightM(altM: number, groundDrawnM: number): number {
  const groundM = groundDrawnM / TERRAIN_EXAGGERATION;
  return groundDrawnM + Math.max(altM - groundM, 0) * VERTICAL_SCALE;
}
