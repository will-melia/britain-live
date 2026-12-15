import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { TERRAIN_EXAGGERATION } from "@/lib/config";

export const PLANES_MODEL_LAYER = "planes-3d";
const MODEL_URL = "/models/airliner.glb";

// The model is Y-up, nose towards +Z, 88 units wing to wing and 95 units nose to tail.
const MODEL_LENGTH_UNITS = 95;
const REAL_LENGTH_M = 37; // a narrow-body airliner
// Keep planes readable when zoomed out: never draw one shorter than this many screen pixels.
const MIN_LENGTH_PX = 30;
// Metres per pixel at zoom 0 on the equator for 512px tiles; divide by 2^zoom and multiply by cos(lat).
const M_PER_PX_Z0 = 78271.517;
// A click this close (in screen pixels) to a plane picks it.
const PICK_RADIUS_PX = 18;

// altM is metres above sea level as reported by the feed; null when it gave none (the plane then sits on the terrain).
export type PlanePosition = { icao24: string; lat: number; lon: number; headingDeg: number; altM: number | null; pitchDeg: number };

type Placed = {
  icao24: string;
  lon: number;
  lat: number;
  altM: number | null;
  headingRad: number;
  pitchRad: number;
  object: THREE.Object3D;
  elevationM: number;
  // Where it was last drawn, in CSS pixels from the canvas top-left; null when behind the camera.
  screen: { x: number; y: number } | null;
};

export type PlanesModelLayer = maplibregl.CustomLayerInterface & {
  setPlanes: (planes: PlanePosition[]) => void;
  // Move existing planes to new lat/lon without rebuilding them. Unknown icao24s are ignored.
  movePlanes: (moves: { icao24: string; lat: number; lon: number; altM: number | null }[]) => void;
  // icao24 of the plane drawn nearest the given canvas point (CSS pixels), if within a few pixels of it.
  pick: (x: number, y: number) => string | null;
  // Where the plane was last drawn, in canvas CSS pixels; null if unknown or behind the camera.
  screenOf: (icao24: string) => { x: number; y: number } | null;
};

// A three.js layer that draws one 3D airliner per aircraft at its lat/lon, heading and real altitude.
// Altitude is scaled by the terrain exaggeration so a plane over a mountain stays above it.
export function createPlanesModelLayer(): PlanesModelLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  let template: THREE.Object3D | null = null;
  let pending: PlanePosition[] | null = null;
  let placed: Placed[] = [];
  let removed = false;

  scene.add(new THREE.AmbientLight(0xffffff, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-1, -1.5, 2);
  scene.add(sun);

  // Returns true if any plane's ground height changed.
  function refreshElevations(): boolean {
    let changed = false;
    for (const p of placed) {
      const e = map.queryTerrainElevation([p.lon, p.lat]) ?? 0;
      if (e !== p.elevationM) {
        p.elevationM = e;
        changed = true;
      }
    }
    return changed;
  }

  function rebuild() {
    if (!template || !pending) return;
    for (const p of placed) scene.remove(p.object);
    placed = pending.map((p) => {
      const object = template!.clone(true);
      object.matrixAutoUpdate = false;
      scene.add(object);
      return {
        icao24: p.icao24,
        lon: p.lon,
        lat: p.lat,
        altM: p.altM,
        headingRad: (p.headingDeg * Math.PI) / 180,
        pitchRad: (p.pitchDeg * Math.PI) / 180,
        object,
        elevationM: 0,
        screen: null,
      };
    });
    refreshElevations();
    map.triggerRepaint();
  }

  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const mainMatrix = new THREE.Matrix4();
  const clip = new THREE.Vector4();

  const layer: PlanesModelLayer = {
    id: PLANES_MODEL_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      new GLTFLoader().load(MODEL_URL, (gltf) => {
        if (removed) return;
        template = gltf.scene;
        // glTF materials default to fully metallic, which looks black with no environment map. Make them matte.
        template.traverse((o) => {
          const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
          if (mat && "metalness" in mat) {
            mat.metalness = 0;
            mat.roughness = 0.8;
            // The map's mirrored axes flip face winding, so the outside faces count as back faces.
            // BackSide draws exactly those; DoubleSide would also draw the inside and z-fight.
            mat.side = THREE.BackSide;
            if ((mat.color.r + mat.color.g + mat.color.b) / 3 > 0.5) {
              // The body's "white" is light grey; push it towards white and self-light it so it stays white
              // whatever the sun angle or map tilt.
              mat.color.lerp(new THREE.Color(0xffffff), 0.75);
              mat.emissive = new THREE.Color(0xffffff);
              mat.emissiveIntensity = 0.35;
            } else {
              // Windows, stripes and gear sit flush on the body: pull them forward so they don't z-fight with it.
              mat.polygonOffset = true;
              mat.polygonOffsetFactor = -2;
              mat.polygonOffsetUnits = -4;
            }
          }
        });
        rebuild();
      });
      // Terrain tiles load after the planes do, so re-sample the ground height once the map settles.
      m.on("idle", onIdle);
    },

    onRemove(m) {
      removed = true;
      m.off("idle", onIdle);
      renderer.dispose();
    },

    render(_gl, args) {
      if (!placed.length) return;
      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      camera.projectionMatrix.copy(mainMatrix);
      camera.projectionMatrixInverse.copy(mainMatrix).invert();

      const canvas = map.getCanvas();
      const mPerPx0 = M_PER_PX_Z0 / 2 ** map.getZoom();
      for (const p of placed) {
        // Metres per model unit: true size, or bigger when that would be too small to see.
        const minMetresPerUnit = (MIN_LENGTH_PX * mPerPx0 * Math.cos((p.lat * Math.PI) / 180)) / MODEL_LENGTH_UNITS;
        const metresPerUnit = Math.max(REAL_LENGTH_M / MODEL_LENGTH_UNITS, minMetresPerUnit);
        // Real altitude, but never lower than half a plane length above the terrain, so slopes and the
        // coarse terrain mesh never slice through it (this is also where ground and no-altitude planes sit).
        const floorM = p.elevationM + metresPerUnit * MODEL_LENGTH_UNITS * 0.5;
        const heightM = p.altM === null ? floorM : Math.max(p.altM * TERRAIN_EXAGGERATION, floorM);
        const merc = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], heightM);
        const s = metresPerUnit * merc.meterInMercatorCoordinateUnits();
        // Model axes in Mercator space (x east, y south, z up): wing, up, nose.
        const sin = Math.sin(p.headingRad);
        const cos = Math.cos(p.headingRad);
        // Pitch tilts the nose up (climbing) or down (descending); the wings stay level.
        const sp = Math.sin(p.pitchRad);
        const cp = Math.cos(p.pitchRad);
        colX.set(cos * s, sin * s, 0);
        colY.set(-sp * sin * s, sp * cos * s, cp * s);
        colZ.set(cp * sin * s, -cp * cos * s, sp * s);
        basis.makeBasis(colX, colY, colZ).setPosition(merc.x, merc.y, merc.z);
        p.object.matrix.copy(basis);
        p.object.matrixWorld.copy(basis);

        // Remember where it lands on screen, for click picking.
        clip.set(merc.x, merc.y, merc.z, 1).applyMatrix4(mainMatrix);
        p.screen =
          clip.w > 0
            ? { x: (clip.x / clip.w * 0.5 + 0.5) * canvas.clientWidth, y: (0.5 - clip.y / clip.w * 0.5) * canvas.clientHeight }
            : null;
      }

      renderer.resetState();
      renderer.render(scene, camera);
    },

    setPlanes(planes) {
      pending = planes;
      rebuild();
    },

    movePlanes(moves) {
      const byId = new Map(placed.map((p) => [p.icao24, p]));
      for (const m of moves) {
        const p = byId.get(m.icao24);
        if (!p) continue;
        p.lat = m.lat;
        p.lon = m.lon;
        p.altM = m.altM;
        p.elevationM = map.queryTerrainElevation([m.lon, m.lat]) ?? p.elevationM;
      }
      map.triggerRepaint();
    },

    screenOf(icao24) {
      return placed.find((p) => p.icao24 === icao24)?.screen ?? null;
    },

    pick(x, y) {
      let best: string | null = null;
      let bestD = PICK_RADIUS_PX ** 2;
      for (const p of placed) {
        if (!p.screen) continue;
        const d = (p.screen.x - x) ** 2 + (p.screen.y - y) ** 2;
        if (d <= bestD) {
          bestD = d;
          best = p.icao24;
        }
      }
      return best;
    },
  };

  function onIdle() {
    // Only repaint on a change, otherwise the repaint would fire another idle event forever.
    if (placed.length && refreshElevations()) map.triggerRepaint();
  }

  return layer;
}
