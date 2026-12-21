import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Ship, ShipModel } from "@/lib/shipsParse";

export const SHIPS_MODEL_LAYER = "ships-3d";
// Below this zoom the map shows flat markers instead: hundreds of boats would pile into a blob.
export const SHIPS_MODEL_MIN_ZOOM = 9;

// Keep boats readable: never draw one shorter than this many screen pixels.
const MIN_LENGTH_PX = 28;
// Metres per pixel at zoom 0 on the equator for 512px tiles; divide by 2^zoom and multiply by cos(lat).
const M_PER_PX_Z0 = 78271.517;
const PICK_RADIUS_PX = 18;

// bow: which way the file's bow points. waterline: share of the model's height that sits under water.
// lengthM: used when the ship's transponder sends no length.
const MODELS: Record<ShipModel, { bow: "+x" | "+z" | "-z"; waterline: number; lengthM: number }> = {
  cargo: { bow: "+x", waterline: 0.3, lengthM: 100 },
  tanker: { bow: "+x", waterline: 0.3, lengthM: 120 },
  passenger: { bow: "+z", waterline: 0.08, lengthM: 40 },
  fishing: { bow: "+x", waterline: 0.12, lengthM: 18 },
  leisure: { bow: "+z", waterline: 0.16, lengthM: 11 },
  tug: { bow: "+z", waterline: 0.15, lengthM: 25 },
  lifeboat: { bow: "+x", waterline: 0.15, lengthM: 14 },
  military: { bow: "-z", waterline: 0.05, lengthM: 60 },
};
const TURN = { "+z": 0, "+x": -Math.PI / 2, "-z": Math.PI };

type Placed = {
  ship: Ship;
  headingRad: number;
  seaM: number;
  at: maplibregl.MercatorCoordinate;
  cosLat: number;
  perM: number; // Mercator units in a metre there
  // Where it was last drawn, in CSS pixels from the canvas top-left; null when behind the camera.
  screen: { x: number; y: number; radius: number } | null;
};

export type ShipsModelLayer = maplibregl.CustomLayerInterface & {
  setShips: (ships: Ship[]) => void;
  // MMSI of the ship drawn nearest the canvas point (CSS pixels), or null.
  pick: (x: number, y: number) => number | null;
};

type Part = { geometry: THREE.BufferGeometry; material: THREE.Material };

// Turns a loaded file into parts that are one unit long, bow towards +Z, centred, waterline at y=0.
function normalise(root: THREE.Object3D, model: ShipModel): Part[] {
  const { bow, waterline } = MODELS[model];
  root.updateMatrixWorld(true);
  const parts: Part[] = [];
  const box = new THREE.Box3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    geometry.applyMatrix4(new THREE.Matrix4().makeRotationY(TURN[bow]));
    geometry.computeBoundingBox();
    box.union(geometry.boundingBox!);
    parts.push({ geometry, material: mesh.material as THREE.Material });
  });
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  for (const { geometry } of parts) {
    geometry.translate(-centre.x, -(box.min.y + size.y * waterline), -centre.z);
    geometry.scale(1 / size.z, 1 / size.z, 1 / size.z);
  }
  // There is no free tanker model, so the tanker is the cargo hull without crates, plus deck pipes.
  if (model === "tanker") {
    const material = new THREE.MeshStandardMaterial({ color: 0x8b2f2f });
    for (const x of [-0.05, 0, 0.05]) {
      const pipe = new THREE.CylinderGeometry(0.014, 0.014, 0.38, 8).rotateX(Math.PI / 2);
      parts.push({ geometry: pipe.translate(x, 0.125, 0.08), material });
    }
    for (const z of [-0.02, 0.18]) {
      const dome = new THREE.SphereGeometry(0.045, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2);
      parts.push({ geometry: dome.translate(0, 0.11, z), material });
    }
  }
  for (const { material } of parts) {
    const mat = material as THREE.MeshStandardMaterial;
    // Metallic materials look black with no environment map.
    mat.metalness = 0;
    mat.roughness = 0.8;
    // The map's mirrored axes flip face winding, so the outside faces count as back faces.
    if (mat.side !== THREE.DoubleSide) mat.side = THREE.BackSide;
  }
  return parts;
}

// One 3D boat per ship, floating at sea level. Ships of one model share instanced meshes.
export function createShipsModelLayer(): ShipsModelLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const templates = new Map<ShipModel, Part[]>();
  let ships: Ship[] = [];
  let groups: { placed: Placed[]; meshes: THREE.InstancedMesh[]; lengthM: number }[] = [];
  let removed = false;

  scene.add(new THREE.AmbientLight(0xffffff, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-1, -1.5, 2);
  scene.add(sun);

  // The sea is 0. Lochs and lakes sit higher, and a boat there floats on their surface.
  const surface = (s: Ship) => Math.max(0, map.queryTerrainElevation([s.lon, s.lat]) ?? 0);

  // Where a ship is in Mercator. It does not depend on the view, so it is worked out when the ship is, not every frame.
  const mercatorAt = (s: Ship, seaM: number) => maplibregl.MercatorCoordinate.fromLngLat([s.lon, s.lat], seaM);

  function rebuild() {
    for (const g of groups) for (const mesh of g.meshes) {
      scene.remove(mesh);
      mesh.dispose();
    }
    groups = [];
    for (const [model, parts] of templates) {
      const own = ships.filter((s) => s.model === model);
      if (!own.length) continue;
      const meshes = parts.map(({ geometry, material }) => {
        const mesh = new THREE.InstancedMesh(geometry, material, own.length);
        mesh.frustumCulled = false;
        scene.add(mesh);
        return mesh;
      });
      const placed = own.map((ship) => {
        const seaM = surface(ship);
        const at = mercatorAt(ship, seaM);
        const cosLat = Math.cos((ship.lat * Math.PI) / 180);
        return { ship, headingRad: ((ship.course ?? 0) * Math.PI) / 180, seaM, at, cosLat, perM: at.meterInMercatorCoordinateUnits(), screen: null };
      });
      groups.push({ placed, meshes, lengthM: MODELS[model].lengthM });
    }
    map.triggerRepaint();
  }

  // Terrain tiles load after the ships do. Repaint only on a change, or idle would fire forever.
  function onIdle() {
    let changed = false;
    for (const g of groups) for (const p of g.placed) {
      const e = surface(p.ship);
      if (e !== p.seaM) {
        p.seaM = e;
        p.at = mercatorAt(p.ship, e);
        changed = true;
      }
    }
    if (changed) map.triggerRepaint();
  }

  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const mainMatrix = new THREE.Matrix4();
  const offset = new THREE.Matrix4();
  const clip = new THREE.Vector4();
  const frustum = new THREE.Frustum();
  const sphere = new THREE.Sphere();

  return {
    id: SHIPS_MODEL_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      const loader = new GLTFLoader();
      for (const model of Object.keys(MODELS) as ShipModel[]) {
        loader.load(
          `/models/ships/${model}.glb`,
          (gltf) => {
            if (removed) return;
            templates.set(model, normalise(gltf.scene, model));
            rebuild();
          },
          undefined,
          (e) => console.warn(`[ships] model ${model} failed`, e),
        );
      }
      m.on("idle", onIdle);
    },

    onRemove(m) {
      removed = true;
      m.off("idle", onIdle);
      renderer.dispose();
    },

    render(_gl, args) {
      if (map.getZoom() < SHIPS_MODEL_MIN_ZOOM || !groups.length) return;
      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      // Instance positions are 32-bit, too coarse for whole-world coordinates, so they are stored
      // relative to the map centre and the centre is folded into the projection in full precision.
      const origin = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
      camera.projectionMatrix.copy(mainMatrix).multiply(offset.makeTranslation(origin.x, origin.y, 0));
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      frustum.setFromProjectionMatrix(camera.projectionMatrix);

      const canvas = map.getCanvas();
      const mPerPx0 = M_PER_PX_Z0 / 2 ** map.getZoom();
      // Only ships in view are placed and drawn: there are well over a thousand round Britain.
      let drawn = 0;
      for (const g of groups) {
        let n = 0;
        for (const p of g.placed) {
          const mPerPx = mPerPx0 * p.cosLat;
          const length = Math.max(p.ship.lengthM ?? g.lengthM, MIN_LENGTH_PX * mPerPx);
          const merc = p.at;
          const s = length * p.perM;
          sphere.center.set(merc.x - origin.x, merc.y - origin.y, merc.z);
          sphere.radius = s;
          if (!frustum.intersectsSphere(sphere)) {
            p.screen = null;
            continue;
          }
          // Model axes in Mercator space (x east, y south, z up): beam, up, bow.
          const sin = Math.sin(p.headingRad);
          const cos = Math.cos(p.headingRad);
          colX.set(cos * s, sin * s, 0);
          colY.set(0, 0, s);
          colZ.set(sin * s, -cos * s, 0);
          basis.makeBasis(colX, colY, colZ).setPosition(merc.x - origin.x, merc.y - origin.y, merc.z);
          for (const mesh of g.meshes) mesh.setMatrixAt(n, basis);
          n++;

          clip.set(merc.x, merc.y, merc.z, 1).applyMatrix4(mainMatrix);
          p.screen =
            clip.w > 0
              ? {
                  x: ((clip.x / clip.w) * 0.5 + 0.5) * canvas.clientWidth,
                  y: (0.5 - (clip.y / clip.w) * 0.5) * canvas.clientHeight,
                  radius: Math.max(PICK_RADIUS_PX, length / mPerPx / 2),
                }
              : null;
        }
        for (const mesh of g.meshes) {
          mesh.count = n;
          mesh.visible = n > 0;
          if (n) mesh.instanceMatrix.needsUpdate = true;
        }
        drawn += n;
      }

      if (!drawn) return;
      renderer.resetState();
      renderer.render(scene, camera);
    },

    setShips(next) {
      ships = next;
      if (map) rebuild();
    },

    pick(x, y) {
      let best: number | null = null;
      let bestScore = 1;
      for (const g of groups) for (const p of g.placed) {
        if (!p.screen) continue;
        const score = Math.hypot(p.screen.x - x, p.screen.y - y) / p.screen.radius;
        if (score <= bestScore) {
          bestScore = score;
          best = p.ship.mmsi;
        }
      }
      return best;
    },
  };
}
