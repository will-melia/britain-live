import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

export const PLANES_MODEL_LAYER = "planes-3d";
const MODEL_URL = "/models/airliner.glb";

// The model is Y-up, nose towards +Z, 88 units wing to wing and 95 units nose to tail.
const MODEL_LENGTH_UNITS = 95;
const REAL_LENGTH_M = 37; // a narrow-body airliner
// Keep planes readable when zoomed out: never draw one shorter than this many screen pixels.
const MIN_LENGTH_PX = 30;
// Metres per pixel at zoom 0 on the equator for 512px tiles; divide by 2^zoom and multiply by cos(lat).
const M_PER_PX_Z0 = 78271.517;

export type PlanePosition = { icao24: string; lat: number; lon: number; headingDeg: number };

type Placed = { lon: number; lat: number; headingRad: number; object: THREE.Object3D; elevationM: number };

export type PlanesModelLayer = maplibregl.CustomLayerInterface & {
  setPlanes: (planes: PlanePosition[]) => void;
};

// A three.js layer that draws one 3D airliner per aircraft at its lat/lon and heading, sitting on the
// terrain surface (same "altitude" as the old flat icons; real altitude comes later).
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
      return { lon: p.lon, lat: p.lat, headingRad: (p.headingDeg * Math.PI) / 180, object, elevationM: 0 };
    });
    refreshElevations();
    map.triggerRepaint();
  }

  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const mainMatrix = new THREE.Matrix4();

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

      const mPerPx0 = M_PER_PX_Z0 / 2 ** map.getZoom();
      for (const p of placed) {
        // Metres per model unit: true size, or bigger when that would be too small to see.
        const minMetresPerUnit = (MIN_LENGTH_PX * mPerPx0 * Math.cos((p.lat * Math.PI) / 180)) / MODEL_LENGTH_UNITS;
        const metresPerUnit = Math.max(REAL_LENGTH_M / MODEL_LENGTH_UNITS, minMetresPerUnit);
        // Hover half a plane length above the terrain so slopes and the coarse terrain mesh never slice through it.
        const merc = maplibregl.MercatorCoordinate.fromLngLat(
          [p.lon, p.lat],
          p.elevationM + metresPerUnit * MODEL_LENGTH_UNITS * 0.5,
        );
        const s = metresPerUnit * merc.meterInMercatorCoordinateUnits();
        // Model axes in Mercator space (x east, y south, z up): wing, up, nose.
        const sin = Math.sin(p.headingRad);
        const cos = Math.cos(p.headingRad);
        colX.set(cos * s, sin * s, 0);
        colY.set(0, 0, s);
        colZ.set(sin * s, -cos * s, 0);
        basis.makeBasis(colX, colY, colZ).setPosition(merc.x, merc.y, merc.z);
        p.object.matrix.copy(basis);
        p.object.matrixWorld.copy(basis);
      }

      renderer.resetState();
      renderer.render(scene, camera);
    },

    setPlanes(planes) {
      pending = planes;
      rebuild();
    },
  };

  function onIdle() {
    // Only repaint on a change, otherwise the repaint would fire another idle event forever.
    if (placed.length && refreshElevations()) map.triggerRepaint();
  }

  return layer;
}
