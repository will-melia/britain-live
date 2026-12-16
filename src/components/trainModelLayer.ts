import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { LonLat } from "@/lib/rail/position";
import { distancesAlong } from "@/lib/trainMotion";
import { carriagePose, type TrainModel } from "@/lib/trainModels";

// Below this zoom the map shows the flat icons instead: a whole country of trains would be a blob.
export const TRAIN_MODEL_MIN_ZOOM = 10;

// lengthM: the whole train, roughly. minPx: never drawn shorter than this many screen pixels.
const MODELS: Record<TrainModel, { lengthM: number; minPx: number }> = {
  bullet: { lengthM: 90, minPx: 52 },
  city: { lengthM: 80, minPx: 48 },
  square: { lengthM: 80, minPx: 48 },
  tram: { lengthM: 32, minPx: 30 },
};

// Metres per pixel at zoom 0 on the equator for 512px tiles; divide by 2^zoom and multiply by cos(lat).
const M_PER_PX_Z0 = 78271.517;
const PICK_RADIUS_PX = 14;

// coords runs the way the train is going; fraction is how far along it the middle of the train is.
// slot lines up trains in the same place side by side.
export type TrainDraw = { key: string; model: TrainModel; coords: LonLat[]; fraction: number; slot: number; tint?: string };

export type TrainModelLayer = maplibregl.CustomLayerInterface & {
  setTrains: (trains: TrainDraw[]) => void;
  // Key of the train drawn nearest the canvas point (CSS pixels), if within a few pixels of it.
  pick: (x: number, y: number) => string | null;
  // Where the middle of the train was last drawn, in canvas CSS pixels.
  screenOf: (key: string) => { x: number; y: number } | null;
};

// One carriage, centred on its own middle, nose towards +Z, wheels on y=0, in the file's units.
// offset: how far ahead of the middle of the train it is.
type Car = { geometry: THREE.BufferGeometry; material: THREE.Material; offset: number; length: number };
type Model = { cars: Car[]; length: number; width: number };

// The files hold one top-level node per carriage (scripts/build-trains.py).
function prepare(root: THREE.Object3D): Model {
  root.updateMatrixWorld(true);
  const whole = new THREE.Box3().setFromObject(root);
  const size = whole.getSize(new THREE.Vector3());
  const cars = root.children.map((node) => {
    const parts: THREE.BufferGeometry[] = [];
    let material!: THREE.Material;
    node.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      for (const name of Object.keys(geometry.attributes))
        if (!["position", "normal", "uv"].includes(name)) geometry.deleteAttribute(name);
      parts.push(geometry);
      material = mesh.material as THREE.Material;
    });
    const geometry = mergeGeometries(parts);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    const offset = (box.min.z + box.max.z) / 2;
    geometry.translate(0, -whole.min.y, -offset);
    return { geometry, material, offset, length: box.max.z - box.min.z };
  });
  return { cars, length: size.z, width: size.x };
}

let loading: Promise<Map<TrainModel, Model>> | undefined;

// Shared by the London and National Rail layers.
function loadModels() {
  loading ??= Promise.all(
    (Object.keys(MODELS) as TrainModel[]).map(async (name) => {
      const gltf = await new GLTFLoader().loadAsync(`/models/trains/${name}.glb`);
      return [name, prepare(gltf.scene)] as const;
    }),
  ).then((entries) => new Map(entries));
  return loading;
}

type Placed = { key: string; cars: THREE.Vector3[] }; // carriage middles, in Mercator coordinates

export function createTrainModelLayer(id: string): TrainModelLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  let models: Map<TrainModel, Model> | null = null;
  // One instanced mesh per model and carriage, replaced by a bigger one when it fills up.
  const meshes = new Map<string, THREE.InstancedMesh>();
  let trains: TrainDraw[] = [];
  let placed: Placed[] = [];
  let removed = false;
  // Instance positions are 32-bit, too coarse for whole-world coordinates, so they are stored
  // relative to the map centre, which is folded into the projection in full precision.
  let origin = new maplibregl.MercatorCoordinate(0, 0);
  const mainMatrix = new THREE.Matrix4();

  scene.add(new THREE.AmbientLight(0xffffff, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-1, -1.5, 2);
  scene.add(sun);

  function meshFor(key: string, car: Car, count: number) {
    let mesh = meshes.get(key);
    if (mesh && mesh.instanceMatrix.count >= count) return mesh;
    if (mesh) {
      scene.remove(mesh);
      mesh.dispose();
    }
    mesh = new THREE.InstancedMesh(car.geometry, car.material, Math.max(32, count * 2));
    mesh.frustumCulled = false;
    meshes.set(key, mesh);
    scene.add(mesh);
    return mesh;
  }

  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const colour = new THREE.Color();
  const offset = new THREE.Matrix4();
  const clip = new THREE.Vector4();

  // Works out where every carriage near the view goes. Run when the trains move or the view does.
  function build() {
    if (!map || !models) return;
    placed = [];
    for (const mesh of meshes.values()) mesh.count = 0;
    const zoom = map.getZoom();
    if (zoom >= TRAIN_MODEL_MIN_ZOOM) {
      const centre = map.getCenter();
      origin = maplibregl.MercatorCoordinate.fromLngLat(centre);
      const bounds = map.getBounds();
      const margin = 0.02;
      const mPerPx0 = M_PER_PX_Z0 / 2 ** zoom;
      const near = trains.flatMap((t) => {
        const dist = distancesAlong(t.coords);
        const d = t.fraction * dist[dist.length - 1];
        const { at } = carriagePose(t.coords, d, 1);
        const inView =
          at[0] > bounds.getWest() - margin && at[0] < bounds.getEast() + margin &&
          at[1] > bounds.getSouth() - margin && at[1] < bounds.getNorth() + margin;
        return inView ? [{ ...t, d, at }] : [];
      });
      const counts = new Map<TrainModel, number>();
      for (const t of near) counts.set(t.model, (counts.get(t.model) ?? 0) + 1);

      for (const t of near) {
        const model = models.get(t.model)!;
        const spec = MODELS[t.model];
        const mPerPx = mPerPx0 * Math.cos((t.at[1] * Math.PI) / 180);
        const unitM = Math.max(spec.lengthM, spec.minPx * mPerPx) / model.length; // metres per file unit
        // Left of the way it runs, as British trains do, so two passing do not hide each other.
        const aside = (0.5 + t.slot * 1.1) * model.width * unitM;
        const cars: THREE.Vector3[] = [];
        model.cars.forEach((car, i) => {
          const pose = carriagePose(t.coords, t.d + car.offset * unitM, car.length * unitM);
          const height = map.queryTerrainElevation(pose.at) ?? 0;
          const merc = maplibregl.MercatorCoordinate.fromLngLat(pose.at, height);
          const perM = merc.meterInMercatorCoordinateUnits();
          const s = unitM * perM;
          const heading = (pose.bearing * Math.PI) / 180;
          const sin = Math.sin(heading);
          const cos = Math.cos(heading);
          const x = merc.x - cos * aside * perM;
          const y = merc.y - sin * aside * perM;
          // Model axes in Mercator space (x east, y south, z up): side, up, nose.
          colX.set(cos * s, sin * s, 0);
          colY.set(0, 0, s);
          colZ.set(sin * s, -cos * s, 0);
          basis.makeBasis(colX, colY, colZ).setPosition(x - origin.x, y - origin.y, merc.z);
          const mesh = meshFor(`${t.model}-${i}`, car, counts.get(t.model)!);
          mesh.setMatrixAt(mesh.count, basis);
          mesh.setColorAt(mesh.count, colour.set(t.tint ?? "#ffffff"));
          mesh.count++;
          // Half a carriage up, for picking.
          cars.push(new THREE.Vector3(x, y, merc.z + 0.8 * s));
        });
        placed.push({ key: t.key, cars });
      }
      for (const mesh of meshes.values()) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    map.triggerRepaint();
  }

  function screen(point: THREE.Vector3) {
    clip.set(point.x, point.y, point.z, 1).applyMatrix4(mainMatrix);
    if (clip.w <= 0) return null;
    const canvas = map.getCanvas();
    return { x: ((clip.x / clip.w) * 0.5 + 0.5) * canvas.clientWidth, y: (0.5 - (clip.y / clip.w) * 0.5) * canvas.clientHeight };
  }

  return {
    id,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      loadModels()
        .then((loaded) => {
          if (removed) return;
          models = loaded;
          build();
        })
        .catch((e) => console.warn("[trains] models failed to load", e));
      // Sizes follow the zoom, and only trains near the view are built.
      m.on("move", build);
    },

    onRemove(m) {
      removed = true;
      m.off("move", build);
      renderer.dispose();
    },

    render(gl, args) {
      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      if (!placed.length) return;
      camera.projectionMatrix.copy(mainMatrix).multiply(offset.makeTranslation(origin.x, origin.y, 0));
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      renderer.resetState();
      // Most trains wait at stations, under roofs the map draws as solid blocks. Squeezing their
      // depth to the front shows them through buildings, as the icons were, while the carriages
      // still hide one another correctly.
      gl.depthRange(0, 0.01);
      renderer.render(scene, camera);
      gl.depthRange(0, 1);
    },

    setTrains(next) {
      trains = next;
      build();
    },

    pick(x, y) {
      let best: string | null = null;
      let bestD = PICK_RADIUS_PX ** 2;
      for (const p of placed)
        for (const car of p.cars) {
          const at = screen(car);
          if (!at) continue;
          const d = (at.x - x) ** 2 + (at.y - y) ** 2;
          if (d <= bestD) [best, bestD] = [p.key, d];
        }
      return best;
    },

    screenOf(key) {
      const cars = placed.find((p) => p.key === key)?.cars;
      return cars ? screen(cars[0].clone().add(cars[cars.length - 1]).multiplyScalar(0.5)) : null;
    },
  };
}
