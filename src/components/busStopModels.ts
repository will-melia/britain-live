import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// The three small models a bus stop is drawn with, in metres. Each has its foot on y = 0, is centred on x = 0 and
// z = 0, and has +z along the road (the way the stop's buses go) and +x away from the road, so the layer only
// has to place them. Drawn as instanced meshes, so every stop in view costs three draw calls in all.
export const STOP_POLE_COLOUR = "#8a9096";
export const STOP_SHELTER_COLOUR = "#a9bfcc";
export const STOP_PLATE_LONDON = "#d3202e"; // TfL red flag
export const STOP_PLATE_OTHER = "#2c5aa8";

function box(w: number, h: number, l: number, hex: string, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, l).toNonIndexed();
  g.translate(x, y, z);
  const c = new THREE.Color(hex);
  const colours = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < colours.length; i += 3) {
    colours[i] = c.r;
    colours[i + 1] = c.g;
    colours[i + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
  g.deleteAttribute("uv");
  return g;
}

export function buildStopModels() {
  const pole = mergeGeometries([box(0.07, 2.6, 0.07, STOP_POLE_COLOUR, 0, 1.3, 0), box(0.2, 0.05, 0.2, STOP_POLE_COLOUR, 0, 0.03, 0)])!;
  // The flag: a plate facing along the road, white so the instance's colour is what shows.
  const plate = mergeGeometries([box(0.5, 0.5, 0.05, "#ffffff", 0, 2.25, 0)])!;
  // The shelter, set back from the post: a roof, a back panel and the two ends, mostly glass.
  const shelter = mergeGeometries([
    box(1.3, 0.08, 3.6, "#6d7a85", 1.1, 2.4, 1.6),
    box(0.05, 2.2, 3.5, STOP_SHELTER_COLOUR, 1.7, 1.2, 1.6),
    box(1.2, 2.2, 0.05, STOP_SHELTER_COLOUR, 1.1, 1.2, -0.15),
    box(1.2, 2.2, 0.05, STOP_SHELTER_COLOUR, 1.1, 1.2, 3.35),
  ])!;
  return { pole, plate, shelter };
}
