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
const LAMP_FLASH = 3; // an emergency light: flashes blue, day and night
const HEAD_LENS = "#cfd6e0"; // lamp colours in daylight, unlit; the glow is added by the shader
const TAIL_LENS = "#5e0f12";
const FLASH_LENS = "#2a5fd0";

export class Parts {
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

  // An emergency light: a box that flashes blue (the shader alternates the two sides of the vehicle).
  flash(w: number, h: number, l: number, x: number, y: number, z: number) {
    return this.add(new THREE.BoxGeometry(w, h, l), FLASH_LENS, x, y, z, LAMP_FLASH);
  }

  // Tail and head lamp markers for models outside this file (a tram's cab ends).
  lampAt(kind: "head" | "tail", w: number, h: number, x: number, y: number, z: number) {
    const head = kind === "head";
    return this.add(new THREE.BoxGeometry(w, h, 0.08), head ? HEAD_LENS : TAIL_LENS, x, y, z, head ? LAMP_HEAD : LAMP_TAIL);
  }

  add(g: THREE.BufferGeometry, hex: string, x: number, y: number, z: number, lamp = LAMP_NONE) {
    g.translate(x, y, z);
    g.setAttribute("lamp", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(lamp), 1));
    // The middle of each lamp, so the lighting shader can draw it bigger at night.
    const at = new Float32Array(g.attributes.position.count * 3);
    if (lamp !== LAMP_NONE) for (let i = 0; i < at.length; i += 3) at.set([x, y, z], i);
    g.setAttribute("lampAt", new THREE.BufferAttribute(at, 3));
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

// A cyclist on a bike, with a small light at each end.
function cyclist(): VehicleModel {
  const lights: VehicleModel["lights"] = { head: [{ x: 0, y: 1.0, z: 0.7 }], tail: [{ x: 0, y: 0.78, z: -0.7 }] };
  const g = new Parts()
    .wheel(0.34, 0.05, 0, 0.55)
    .wheel(0.34, 0.05, 0, -0.55)
    .box(0.05, 0.05, 1.0, DARK, 0, 0.58, 0) // frame
    .box(0.04, 0.5, 0.05, DARK, 0, 0.8, 0.5) // forks and head tube
    .box(0.5, 0.04, 0.04, DARK, 0, 1.03, 0.52) // handlebars
    .box(0.05, 0.3, 0.05, DARK, 0, 0.8, -0.25) // seat post
    .box(0.1, 0.07, 0.24, DARK, 0, 0.97, -0.25) // saddle
    .box(0.12, 0.5, 0.15, DARK, 0.1, 0.75, -0.1) // legs
    .box(0.12, 0.5, 0.15, DARK, -0.1, 0.75, 0.05)
    .box(0.4, 0.5, 0.24, BODY, 0, 1.3, -0.02) // torso, in a bright jacket
    .box(0.09, 0.09, 0.5, BODY, 0.2, 1.22, 0.3) // arms to the bars
    .box(0.09, 0.09, 0.5, BODY, -0.2, 1.22, 0.3)
    .box(0.22, 0.2, 0.24, "#d9d9d9", 0, 1.68, 0.06) // helmet
    .lamps(lights, 0.1, 0.08)
    .merge();
  return { geometry: g, lights };
}

const AMBO_GREEN = "#2f9e6a";
const HI_VIS = "#d8e02a";

// An ambulance: white box with a green and yellow band, a bar of blue lights over the cab, and flashers at both ends.
function ambulance(): VehicleModel {
  const { length: L, width: W } = VEHICLES.ambulance;
  const lights: VehicleModel["lights"] = { head: pair(0.8, 0.75, L / 2), tail: pair(0.85, 1.0, -L / 2) };
  const g = new Parts()
    .box(W, 0.9, L, BODY, 0, 0.85, 0)
    .box(W, 1.55, 3.9, BODY, 0, 1.97, -0.95) // patient compartment, to 2.75
    .box(W - 0.05, 0.85, 1.7, BODY, 0, 1.72, 2.05) // cab
    .box(W - 0.2, 0.5, 0.05, GLASS, 0, 1.85, L / 2 - 0.02) // windscreen
    .box(W + 0.02, 0.45, 1.0, GLASS, 0, 1.8, 2.05) // cab side windows
    .box(W + 0.02, 0.22, L - 0.3, AMBO_GREEN, 0, 1.0, 0) // the green band
    .box(W + 0.02, 0.1, L - 0.3, HI_VIS, 0, 1.2, 0)
    .wheels(0.4, 0.26, [-0.9, 0.9], [-1.85, 1.85])
    .flash(0.5, 0.14, 0.3, 0.45, 2.22, 1.7) // bar over the cab
    .flash(0.5, 0.14, 0.3, -0.45, 2.22, 1.7)
    .flash(0.3, 0.14, 0.1, 0.5, 1.0, L / 2 - 0.03) // front flashers
    .flash(0.3, 0.14, 0.1, -0.5, 1.0, L / 2 - 0.03)
    .flash(0.3, 0.16, 0.1, 0.9, 2.7, -L / 2 + 0.03) // rear flashers at the roof corners
    .flash(0.3, 0.16, 0.1, -0.9, 2.7, -L / 2 + 0.03)
    .lamps(lights, 0.3, 0.2)
    .merge();
  return { geometry: g, lights };
}

// A police car: a white estate with blue and yellow squares along the side and a bar of blue lights on the roof.
function police(): VehicleModel {
  const { length: L, width: W } = VEHICLES.police;
  const lights: VehicleModel["lights"] = { head: pair(0.66, 0.62, L / 2), tail: pair(0.66, 0.7, -L / 2) };
  const g = new Parts()
    .box(W, 0.66, L, BODY, 0, 0.55, 0)
    .box(1.62, 0.5, 2.5, BODY, 0, 1.1, -0.2)
    .box(1.66, 0.26, 2.2, GLASS, 0, 1.12, -0.2)
    .box(W + 0.02, 0.17, L - 0.5, "#1d4fa8", 0, 0.5, 0) // the stripes along the side
    .box(W + 0.02, 0.11, L - 0.5, "#e8d72a", 0, 0.66, 0)
    .wheels(0.32, 0.22, [-0.87, 0.87], [-1.45, 1.45])
    .box(0.9, 0.08, 0.3, DARK, 0, 1.4, -0.2) // light bar
    .flash(0.4, 0.12, 0.28, 0.32, 1.48, -0.2)
    .flash(0.4, 0.12, 0.28, -0.32, 1.48, -0.2)
    .flash(0.3, 0.12, 0.1, 0.35, 0.8, L / 2 - 0.03) // grille flashers
    .flash(0.3, 0.12, 0.1, -0.35, 0.8, L / 2 - 0.03)
    .flash(0.3, 0.1, 0.1, 0.5, 1.02, -L / 2 + 0.03) // rear window flashers
    .flash(0.3, 0.1, 0.1, -0.5, 1.02, -L / 2 + 0.03)
    .lamps(lights, 0.34, 0.14)
    .merge();
  return { geometry: g, lights };
}

const FIRE_RED = "#c2191d";

// A fire engine: red cab and body, a white stripe, a ladder along the roof, and blue lights on the cab.
function fire(): VehicleModel {
  const { length: L, width: W } = VEHICLES.fire;
  const lights: VehicleModel["lights"] = { head: pair(0.9, 0.9, L / 2), tail: pair(0.95, 1.1, -L / 2) };
  const g = new Parts()
    .box(2.3, 0.4, L, DARK, 0, 0.75, 0) // chassis
    .box(W, 1.0, 6.4, FIRE_RED, 0, 1.45, -1.4) // lockers
    .box(W - 0.05, 0.7, 6.4, FIRE_RED, 0, 2.3, -1.4) // upper body, to 2.65
    .box(W - 0.05, 1.85, 2.5, FIRE_RED, 0, 1.97, 3.0) // cab, to 2.9
    .box(W - 0.2, 0.55, 0.05, GLASS, 0, 2.35, L / 2 - 0.02) // windscreen
    .box(W + 0.02, 0.5, 1.4, GLASS, 0, 2.35, 3.0) // cab side windows
    .box(W + 0.02, 0.16, L - 0.3, "#f2f2f0", 0, 1.1, 0) // white stripe
    .box(0.45, 0.1, 6.0, "#bfc5cc", 0.45, 2.75, -1.4) // the ladder, on top
    .box(0.45, 0.1, 6.0, "#bfc5cc", -0.45, 2.75, -1.4)
    .box(1.0, 0.06, 5.9, "#9aa0a8", 0, 2.7, -1.4)
    .wheels(0.5, 0.3, [-1.1, 1.1], [-3.3, -1.8, 3.1])
    .flash(0.45, 0.16, 0.3, 0.5, 3.0, 3.0) // bar on the cab roof
    .flash(0.45, 0.16, 0.3, -0.5, 3.0, 3.0)
    .flash(0.3, 0.14, 0.1, 0.55, 1.15, L / 2 - 0.03) // front flashers
    .flash(0.3, 0.14, 0.1, -0.55, 1.15, L / 2 - 0.03)
    .flash(0.3, 0.16, 0.1, 1.0, 2.5, -L / 2 + 0.03) // rear flashers
    .flash(0.3, 0.16, 0.1, -1.0, 2.5, -L / 2 + 0.03)
    .lamps(lights, 0.4, 0.26)
    .merge();
  return { geometry: g, lights };
}

const BUILD: Record<VehicleKind, () => VehicleModel> = { hatchback, saloon, van, bus, lorry, motorbike, cyclist, ambulance, police, fire };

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
  // A cyclist's colour is the jacket: bright, so they show.
  cyclist: hexes(["#f4d21f", "#e8531f", "#b8252b", "#2f5d9e", "#1c1d20", "#3fa05f", "#f2f2f0", "#d1338a"]),
  // Emergency vehicles carry their own colours in the model: the tint is plain white.
  ambulance: hexes(Array(8).fill("#ffffff")),
  police: hexes(Array(8).fill("#ffffff")),
  fire: hexes(Array(8).fill("#ffffff")),
};
