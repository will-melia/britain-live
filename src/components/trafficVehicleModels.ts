import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { VEHICLES, type VehicleKind } from "@/lib/trafficSim";

// One simple model per vehicle kind, built from boxes and cylinders (no model files). Every model faces +Z
// (the nose), has its wheels on y=0, is centred on x=0 and z=0, and is exactly VEHICLES[kind].length long and
// .width wide, so the layer only has to stretch it along Z for a vehicle's own length. Vertex colours give
// body (white, so the per-vehicle tint shows), glass, tyres and trim; the instance tint multiplies them.

// Where lamps will go on a model, in model space. The headlight / brake-light step attaches its geometry here.
export type LightAnchor = { x: number; y: number; z: number };
export type VehicleModel = {
  geometry: THREE.BufferGeometry;
  lights: { head: LightAnchor[]; tail: LightAnchor[] };
};

const BODY = "#ffffff";
const GLASS = "#27303a";
const TYRE = "#111111";
const DARK = "#2a2d31";

// Lamp markers, in the "lamp" vertex attribute: what the lighting shader makes glow.
const LAMP_NONE = 0;
const LAMP_HEAD = 1;
const LAMP_TAIL = 2;
const HEAD_LENS = "#cfd6e0"; // lamp colours in daylight, unlit; the glow is added by the shader
const TAIL_LENS = "#5e0f12";

class Parts {
  private list: THREE.BufferGeometry[] = [];

  // A box w wide (x), h tall (y), l long (z), centred at x, y, z.
  box(w: number, h: number, l: number, hex: string, x: number, y: number, z: number) {
    return this.add(new THREE.BoxGeometry(w, h, l), hex, x, y, z);
  }

  // A wheel pair-side: radius r, thickness t, axle along x, centred at x, r, z.
  wheel(r: number, t: number, x: number, z: number) {
    return this.add(new THREE.CylinderGeometry(r, r, t, 12).rotateZ(Math.PI / 2), TYRE, x, r, z);
  }

  // Wheels at each of the xs and zs.
  wheels(r: number, t: number, xs: number[], zs: number[]) {
    for (const x of xs) for (const z of zs) this.wheel(r, t, x, z);
    return this;
  }

  // Lamps at the anchors: small slabs sitting just proud of the front (head) or back (tail) face, w wide, h tall.
  lamps(lights: VehicleModel["lights"], w: number, h: number) {
    for (const a of lights.head) this.add(new THREE.BoxGeometry(w, h, 0.08), HEAD_LENS, a.x, a.y, a.z - 0.02, LAMP_HEAD);
    for (const a of lights.tail) this.add(new THREE.BoxGeometry(w, h, 0.08), TAIL_LENS, a.x, a.y, a.z + 0.02, LAMP_TAIL);
    return this;
  }

  private add(g: THREE.BufferGeometry, hex: string, x: number, y: number, z: number, lamp = LAMP_NONE) {
    g.translate(x, y, z);
    g.setAttribute("lamp", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(lamp), 1));
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colours, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    this.list.push(g);
    return this;
  }

  merge() {
    const g = mergeGeometries(this.list);
    for (const p of this.list) p.dispose();
    return g;
  }
}

// A pair of lamps either side of the middle, at height y, on the front (head) or back (tail) face.
const pair = (x: number, y: number, z: number): LightAnchor[] => [
  { x: -x, y, z },
  { x, y, z },
];

function hatchback(): VehicleModel {
  const { length: L, width: W } = VEHICLES.hatchback;
  const lights: VehicleModel["lights"] = { head: pair(0.62, 0.6, L / 2), tail: pair(0.62, 0.65, -L / 2) };
  const g = new Parts()
    .box(W, 0.62, L, BODY, 0, 0.53, 0)
    .box(1.6, 0.5, 2.3, BODY, 0, 1.09, -0.2)
    .box(1.64, 0.26, 2.0, GLASS, 0, 1.12, -0.2)
    .wheels(0.32, 0.22, [-0.85, 0.85], [-1.35, 1.35])
    .lamps(lights, 0.34, 0.14)
    .merge();
  return { geometry: g, lights };
}

function saloon(): VehicleModel {
  const { length: L, width: W } = VEHICLES.saloon;
  const lights: VehicleModel["lights"] = { head: pair(0.64, 0.62, L / 2), tail: pair(0.64, 0.7, -L / 2) };
  const g = new Parts()
    .box(W, 0.62, L, BODY, 0, 0.53, 0)
    .box(1.62, 0.48, 2.2, BODY, 0, 1.08, -0.25) // shorter cabin than the hatchback: a separate boot behind it
    .box(1.66, 0.24, 2.0, GLASS, 0, 1.11, -0.25)
    .wheels(0.32, 0.22, [-0.87, 0.87], [-1.5, 1.5])
    .lamps(lights, 0.34, 0.14)
    .merge();
  return { geometry: g, lights };
}

function van(): VehicleModel {
  const { length: L, width: W } = VEHICLES.van;
  const lights: VehicleModel["lights"] = { head: pair(0.7, 0.75, L / 2), tail: pair(0.8, 0.9, -L / 2) };
  const g = new Parts()
    .box(W, 0.7, L, BODY, 0, 0.6, 0)
    .box(W, 1.15, 3.5, BODY, 0, 1.525, -0.95) // load area, to the full height
    .box(W - 0.05, 0.55, 1.5, BODY, 0, 1.225, 1.5) // cab
    .box(W - 0.03, 0.3, 1.3, GLASS, 0, 1.25, 1.55)
    .wheels(0.36, 0.24, [-0.9, 0.9], [-1.7, 1.7])
    .lamps(lights, 0.3, 0.2)
    .merge();
  return { geometry: g, lights };
}

// A double-decker, the one most people picture.
function bus(): VehicleModel {
  const { length: L, width: W } = VEHICLES.bus;
  const lights: VehicleModel["lights"] = { head: pair(0.85, 0.8, L / 2), tail: pair(0.9, 0.95, -L / 2) };
  const g = new Parts()
    .box(W, 3.95, L, BODY, 0, 2.325, 0) // body, 0.35 to 4.3
    .box(W + 0.02, 0.55, L - 1.6, GLASS, 0, 1.5, 0) // lower deck windows
    .box(W + 0.02, 0.55, L - 1.6, GLASS, 0, 3.4, 0) // upper deck windows
    .box(W - 0.2, 0.6, L + 0.02, GLASS, 0, 1.5, 0) // windscreen and rear window, poking past the ends
    .box(W - 0.2, 0.6, L + 0.02, GLASS, 0, 3.4, 0)
    .box(W - 0.1, 0.12, L - 0.1, DARK, 0, 0.4, 0) // skirt
    .wheels(0.5, 0.3, [-1.1, 1.1], [-3.4, 3.5])
    .lamps(lights, 0.36, 0.22)
    .merge();
  return { geometry: g, lights };
}

// A rigid lorry: cab at the front, a tall box behind.
function lorry(): VehicleModel {
  const { length: L, width: W } = VEHICLES.lorry;
  const lights: VehicleModel["lights"] = { head: pair(0.85, 1.05, L / 2), tail: pair(0.95, 1.05, -L / 2) };
  const g = new Parts()
    .box(2.3, 0.4, L, DARK, 0, 0.75, 0) // chassis
    .box(W, 2.95, 9.5, BODY, 0, 2.425, -1.25) // load box, 0.95 to 3.9
    .box(W - 0.05, 2.2, 2.2, BODY, 0, 2.05, 4.9) // cab
    .box(W - 0.2, 0.8, 0.03, GLASS, 0, 2.55, L / 2) // windscreen
    .box(W - 0.01, 0.6, 1.2, GLASS, 0, 2.55, 4.95) // side windows
    .wheels(0.5, 0.3, [-1.05, 1.05], [-4.5, -3.3, 4.6])
    .lamps(lights, 0.4, 0.26)
    .merge();
  return { geometry: g, lights };
}

// A motorbike with its rider.
function motorbike(): VehicleModel {
  const { length: L } = VEHICLES.motorbike;
  const lights: VehicleModel["lights"] = { head: [{ x: 0, y: 0.95, z: 0.7 }], tail: [{ x: 0, y: 0.85, z: -L / 2 }] };
  const g = new Parts()
    .box(0.3, 0.4, 1.3, BODY, 0, 0.7, 0) // frame, tank and engine
    .box(0.28, 0.08, 0.7, DARK, 0, 0.94, -0.3) // seat
    .box(0.08, 0.6, 0.08, DARK, 0, 0.6, 0.65) // forks
    .box(0.76, 0.05, 0.06, DARK, 0, 1.0, 0.55) // handlebars
    .box(0.42, 0.6, 0.3, DARK, 0, 1.2, -0.2) // rider's body
    .box(0.28, 0.28, 0.3, DARK, 0, 1.64, -0.1) // helmet
    .wheel(0.33, 0.12, 0, 0.7)
    .wheel(0.33, 0.14, 0, -0.7)
    .lamps(lights, 0.16, 0.12)
    .merge();
  return { geometry: g, lights };
}

const BUILD: Record<VehicleKind, () => VehicleModel> = { hatchback, saloon, van, bus, lorry, motorbike };

export const buildVehicleModel = (kind: VehicleKind): VehicleModel => BUILD[kind]();

// Eight body colours per kind (a vehicle's colour index picks one, so repeats make a colour more common).
const hexes = (list: string[]) => list.map((h) => new THREE.Color(h));
const CAR_COLOURS = hexes(["#f2f2f0", "#1c1d20", "#9ea3a8", "#5b6068", "#2f5d9e", "#a82a2a", "#3f7a4f", "#c9a23a"]);
export const VEHICLE_COLOURS: Record<VehicleKind, THREE.Color[]> = {
  hatchback: CAR_COLOURS,
  saloon: CAR_COLOURS,
  van: hexes(["#f2f2f0", "#f2f2f0", "#f2f2f0", "#9ea3a8", "#2f5d9e", "#1c1d20", "#a82a2a", "#c9a23a"]),
  bus: hexes(["#b8252b", "#b8252b", "#b8252b", "#b8252b", "#b8252b", "#2f5d9e", "#3f7a4f", "#f2f2f0"]),
  lorry: hexes(["#f2f2f0", "#f2f2f0", "#f2f2f0", "#2f5d9e", "#a82a2a", "#9ea3a8", "#3f7a4f", "#c9a23a"]),
  motorbike: hexes(["#1c1d20", "#1c1d20", "#a82a2a", "#2f5d9e", "#9ea3a8", "#f2f2f0", "#c9701f", "#3f7a4f"]),
};
