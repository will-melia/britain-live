import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { AircraftKind } from "../lib/aircraftKind";

// Every prepared model is this long in its longest horizontal direction, nose towards +Z, Y up, centred.
export const MODEL_LENGTH_UNITS = 95;

type ModelSpec = {
  file: string;
  yawDeg: number; // turns the file's nose towards +Z
  lengthM: number; // real size
  minPx: number; // never drawn smaller than this on screen
  floor: number; // lowest height of the centre above the terrain, as a share of the length
  pitches: boolean; // tilts when climbing or descending
  paint: "original" | "white" | "white-blue";
};

const plane = { yawDeg: 0, floor: 0.5, pitches: true, paint: "white-blue" } as const;
const narrow: ModelSpec = { ...plane, file: "airliner", lengthM: 37, minPx: 30, paint: "original" };

export const MODELS: Record<AircraftKind, ModelSpec> = {
  narrow,
  turbo: { ...narrow, lengthM: 27, minPx: 24 }, // no good turboprop model: the airliner, smaller
  wide: { ...plane, file: "widebody", lengthM: 65, minPx: 38 },
  bizjet: { ...plane, file: "business-jet", lengthM: 21, minPx: 24 },
  light: { ...plane, file: "light-plane", yawDeg: 180, lengthM: 10, minPx: 22, paint: "white" },
  heli: { ...plane, file: "helicopter", yawDeg: -90, lengthM: 14, minPx: 28, floor: 0.2, pitches: false },
  fast: { ...plane, file: "fighter", lengthM: 16, minPx: 24 },
  glider: { ...plane, file: "hang-glider", yawDeg: 90, lengthM: 11, minPx: 24, floor: 0.2, paint: "white" },
  balloon: { ...plane, file: "balloon", lengthM: 18, minPx: 24, floor: 0.8, pitches: false },
  drone: { ...plane, file: "drone", lengthM: 3, minPx: 18, floor: 0.3, pitches: false, paint: "white" },
  parachute: { ...plane, file: "parachute", yawDeg: 90, lengthM: 8, minPx: 22, floor: 0.4, pitches: false, paint: "white" },
  vehicle: { ...plane, file: "pickup", lengthM: 6, minPx: 16, floor: 0.2, pitches: false, paint: "white" },
};

// The airliner's own colours, so every repainted model matches it.
const BODY = "#e4e4e4";
const DETAIL = "#333333";
const TRIM = "#2a7da8";

// Source colour (sRGB, 0..1) -> airliner palette: dark stays dark, blue stays blue if kept, the rest is white.
export function repaint(r: number, g: number, b: number, keepBlue: boolean): string {
  const max = Math.max(r, g, b);
  if (max < 0.36) return DETAIL;
  const min = Math.min(r, g, b);
  const isBlue = max === b ? (max - min) / max > 0.4 : max === g && b > (r + max) / 2 && (max - min) / max > 0.4;
  return keepBlue && isBlue ? TRIM : BODY;
}

function repaintTexture(source: THREE.Texture, keepBlue: boolean): THREE.Texture {
  const image = source.image as ImageBitmap;
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = pixels.data;
  const cache = new Map<number, THREE.RGB>();
  for (let i = 0; i < d.length; i += 4) {
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    let c = cache.get(key);
    if (!c) {
      const hex = parseInt(repaint(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, keepBlue).slice(1), 16);
      c = { r: hex >> 16, g: (hex >> 8) & 255, b: hex & 255 };
      cache.set(key, c);
    }
    d[i] = c.r;
    d[i + 1] = c.g;
    d[i + 2] = c.b;
  }
  ctx.putImageData(pixels, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = false;
  texture.wrapS = source.wrapS;
  texture.wrapT = source.wrapT;
  return texture;
}

// Matte and self-lit, so white stays white whatever the sun angle or map tilt.
function material(params: THREE.MeshStandardMaterialParameters) {
  return new THREE.MeshStandardMaterial({
    metalness: 0,
    roughness: 0.8,
    emissive: 0xffffff,
    emissiveIntensity: 0.35,
    // The map's mirrored axes flip face winding, so the outside faces count as back faces.
    // BackSide draws exactly those; DoubleSide would also draw the inside and z-fight.
    side: THREE.BackSide,
    ...params,
  });
}

// Turns a loaded file into as few meshes as possible, repainted, facing +Z and scaled to MODEL_LENGTH_UNITS.
function prepare(scene: THREE.Object3D, spec: ModelSpec): THREE.Object3D {
  const keepBlue = spec.paint === "white-blue";
  // Parts to merge, keyed by what they are drawn with.
  const groups = new Map<string, { material: THREE.Material; parts: THREE.BufferGeometry[] }>();
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const src = mesh.material as THREE.MeshStandardMaterial;
    const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
    geometry.applyMatrix4(mesh.matrixWorld);
    // A mirrored node turns its triangles inside out once the transform is baked in: turn them back.
    if (mesh.matrixWorld.determinant() < 0) {
      for (const attr of Object.values(geometry.attributes)) {
        const a = attr as THREE.BufferAttribute;
        for (let v = 0; v < a.count; v += 3) {
          for (let k = 0; k < a.itemSize; k++) {
            const tmp = a.getComponent(v + 1, k);
            a.setComponent(v + 1, k, a.getComponent(v + 2, k));
            a.setComponent(v + 2, k, tmp);
          }
        }
      }
    }
    for (const name of Object.keys(geometry.attributes)) {
      if (name !== "position" && name !== "normal" && !(name === "uv" && src.map)) geometry.deleteAttribute(name);
    }

    let key: string;
    let make: () => THREE.Material;
    if (src.map) {
      const map = src.map;
      key = src.uuid;
      make = () => material({ map: spec.paint === "original" ? map : repaintTexture(map, keepBlue) });
    } else {
      const s = src.color.clone().convertLinearToSRGB();
      const colour = new THREE.Color(repaint(s.r, s.g, s.b, keepBlue));
      const count = geometry.getAttribute("position").count;
      const colours = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) colour.toArray(colours, i * 3);
      geometry.setAttribute("color", new THREE.BufferAttribute(colours, 3));
      // Windows, stripes and gear sit flush on the body: pull them forward so they don't z-fight with it.
      const isBody = colour.getHex() === new THREE.Color(BODY).getHex();
      key = isBody ? "body" : "detail";
      make = () =>
        material({
          vertexColors: true,
          ...(isBody ? {} : { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }),
        });
    }
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { material: make(), parts: [] }));
    group.parts.push(geometry);
  });

  const model = new THREE.Group();
  for (const g of groups.values()) model.add(new THREE.Mesh(mergeGeometries(g.parts), g.material));

  // Turn, centre and scale the geometry itself, so the layer only has to place it.
  const turn = new THREE.Matrix4().makeRotationY((spec.yawDeg * Math.PI) / 180);
  for (const child of model.children) (child as THREE.Mesh).geometry.applyMatrix4(turn);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const scale = MODEL_LENGTH_UNITS / Math.max(size.x, size.z);
  for (const child of model.children) {
    (child as THREE.Mesh).geometry.translate(-centre.x, -centre.y, -centre.z).scale(scale, scale, scale);
  }
  return model;
}

// Loads each model file once and calls back per kind as it becomes ready.
export function loadModels(onModel: (kind: AircraftKind, model: THREE.Object3D) => void) {
  const loader = new GLTFLoader();
  const files = new Map<string, Promise<THREE.Object3D>>();
  for (const [kind, spec] of Object.entries(MODELS) as [AircraftKind, ModelSpec][]) {
    let file = files.get(spec.file);
    if (!file) {
      file = loader.loadAsync(`/models/${spec.file}.glb`).then((gltf) => prepare(gltf.scene, spec));
      files.set(spec.file, file);
    }
    file.then((model) => onModel(kind, model)).catch((e) => console.warn(`[planes] model ${spec.file} failed`, e));
  }
}
