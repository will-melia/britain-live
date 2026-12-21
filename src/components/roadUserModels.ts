import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { SECTION_M, TRAM_WIDTH_M } from "@/lib/trafficTrams";
import { Parts } from "./trafficVehicleModels";

// Models for the road users that are not vehicles of the car simulation: pedestrians (one instanced mesh, its
// legs and arms swung in the vertex shader by the walker's own stride, so no skeleton) and the three section
// shapes of a tram. As the vehicle models: they face +Z, stand on y=0, are centred on x=0 and z=0, and are in
// metres, so the layer scales them by one metre in Mercator units.

export const PED_HEIGHT_M = 1.7;

const PED_SKIN = "#c8997a";
const PED_HAIR = "#2a2320";
const PED_TROUSERS = "#2d3345";
// What walkers wear on top: the instance tint picks one.
export const PED_COLOURS = ["#c23b3b", "#2f5d9e", "#2f7a4f", "#e0b53a", "#e8e8e6", "#1c1d20", "#8a4fa0", "#d77a2b"].map((h) => new THREE.Color(h));

// One walker: legs and arms swing about the hip and shoulder (the "swing" attribute: the sign the limb swings,
// and the height of its pivot), and `part` 1 marks what keeps its own colour (skin, trousers, hair) when the
// instance tint (the top) colours the rest.
export function buildPedestrianGeometry(): THREE.BufferGeometry {
  const list: THREE.BufferGeometry[] = [];
  const add = (w: number, h: number, d: number, hex: string, x: number, y: number, z: number, own: boolean, swing = 0, pivot = 0) => {
    const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    const n = g.attributes.position.count;
    const c = new THREE.Color(own ? hex : "#ffffff");
    const colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colours, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    g.setAttribute("part", new THREE.BufferAttribute(new Float32Array(n).fill(own ? 1 : 0), 1));
    const sw = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      sw[i * 2] = swing;
      sw[i * 2 + 1] = pivot;
    }
    g.setAttribute("swing", new THREE.BufferAttribute(sw, 2));
    g.deleteAttribute("uv");
    list.push(g);
  };
  add(0.15, 0.82, 0.17, PED_TROUSERS, 0.1, 0.41, 0, true, 1, 0.82); // legs
  add(0.15, 0.82, 0.17, PED_TROUSERS, -0.1, 0.41, 0, true, -1, 0.82);
  add(0.42, 0.62, 0.25, "#ffffff", 0, 1.13, 0, false); // the top
  add(0.11, 0.6, 0.13, "#ffffff", 0.265, 1.1, 0, false, -1, 1.42); // arms, swinging against the legs
  add(0.11, 0.6, 0.13, "#ffffff", -0.265, 1.1, 0, false, 1, 1.42);
  add(0.22, 0.24, 0.23, PED_SKIN, 0, 1.56, 0.01, true); // head
  add(0.235, 0.09, 0.245, PED_HAIR, 0, 1.675, 0, true);
  const g = mergeGeometries(list)!;
  for (const p of list) p.dispose();
  return g;
}

// The walkers' material: standard, lit by the scene lights, plus the limb swing and untinted parts.
export function pedestrianMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute float part;
        attribute vec2 swing;
        attribute vec2 gait;`,
      )
      .replace(
        "#include <color_vertex>",
        `#include <color_vertex>
        if (part > 0.5) vColor.rgb = color.rgb;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        float swung = sin(gait.x) * gait.y * swing.x * 0.55;
        transformed.z += swung * (swing.y - transformed.y);`,
      );
  };
  return material;
}

const W = TRAM_WIDTH_M;
const L = SECTION_M;
const TRAM_DARK = "#2a2d31";
const TRAM_GLASS = "#222a33";
const TRAM_ROOF = "#8e949b";
const WHITE = "#ffffff";

type Cab = "front" | "rear" | "none";

// One section of a tram: a long low box, tinted by the livery, a band of windows, a grey roof with its equipment,
// bogies, and (at an end with a cab) a windscreen and lamps. The bellows join sections through the gap between.
function tramSection(cab: Cab, pantograph: boolean): THREE.BufferGeometry {
  const p = new Parts()
    .box(W, 0.35, L, TRAM_DARK, 0, 0.5, 0) // under frame
    .box(W, 2.3, L, WHITE, 0, 1.75, 0) // body, 0.6 to 2.9
    .box(W + 0.02, 0.95, L - 1.0, TRAM_GLASS, 0, 2.05, 0) // windows
    .box(W - 0.35, 0.3, L - 0.3, TRAM_ROOF, 0, 3.05, 0) // roof
    .box(W + 0.02, 0.5, 1.3, TRAM_DARK, 0, 1.3, -L * 0.25) // doors
    .box(W + 0.02, 0.5, 1.3, TRAM_DARK, 0, 1.3, L * 0.25)
    .box(2.0, 0.45, 2.0, TRAM_DARK, 0, 0.4, -L / 2 + 1.6) // bogies
    .box(2.0, 0.45, 2.0, TRAM_DARK, 0, 0.4, L / 2 - 1.6);
  if (pantograph) p.box(0.15, 0.55, 1.4, TRAM_DARK, 0, 3.5, 0).box(1.6, 0.06, 0.08, TRAM_DARK, 0, 3.8, 0);
  else p.box(1.2, 0.3, 2.0, "#6e747b", 0, 3.35, 0); // air conditioning on the roof
  const half = L / 2;
  if (cab === "front") {
    p.box(W - 0.3, 1.2, 0.06, TRAM_GLASS, 0, 2.05, half + 0.015) // windscreen
      .box(W - 0.1, 0.5, 0.2, TRAM_DARK, 0, 0.95, half - 0.05) // bumper
      .lampAt("head", 0.34, 0.16, 0.8, 0.95, half + 0.06)
      .lampAt("head", 0.34, 0.16, -0.8, 0.95, half + 0.06)
      .box(W - 0.3, 2.2, 0.5, TRAM_DARK, 0, 1.75, -half - 0.25); // bellows to the next section
  } else if (cab === "rear") {
    p.box(W - 0.3, 1.2, 0.06, TRAM_GLASS, 0, 2.05, -half - 0.015)
      .box(W - 0.1, 0.5, 0.2, TRAM_DARK, 0, 0.95, -half + 0.05)
      .lampAt("tail", 0.34, 0.16, 0.8, 0.95, -half - 0.06)
      .lampAt("tail", 0.34, 0.16, -0.8, 0.95, -half - 0.06)
      .box(W - 0.3, 2.2, 0.5, TRAM_DARK, 0, 1.75, half + 0.25);
  }
  return p.merge();
}

// The three shapes of a tram, nose forwards: the leading section (head lamps), a middle one, the trailing one
// (a cab facing back, with red tail lamps). Bellows fill the gap between each pair.
export function buildTramGeometries(): { front: THREE.BufferGeometry; mid: THREE.BufferGeometry; rear: THREE.BufferGeometry } {
  return { front: tramSection("front", false), mid: tramSection("none", true), rear: tramSection("rear", false) };
}
