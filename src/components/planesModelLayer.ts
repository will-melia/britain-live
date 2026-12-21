import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import type { AircraftKind } from "@/lib/aircraftKind";
import { drawnHeightM } from "@/lib/drawnHeight";
import { MODELS, MODEL_LENGTH_UNITS, loadModels } from "./aircraftModels";

export const PLANES_MODEL_LAYER = "planes-3d";

// Metres per pixel at zoom 0 on the equator for 512px tiles; divide by 2^zoom and multiply by cos(lat).
const M_PER_PX_Z0 = 78271.517;
// A click this close (in screen pixels) to a plane picks it.
const PICK_RADIUS_PX = 18;

// altM is metres above sea level as reported by the feed; null when it gave none (the plane then sits on the terrain).
export type PlanePosition = { icao24: string; kind: AircraftKind; lat: number; lon: number; headingDeg: number; altM: number | null; pitchDeg: number };

type Placed = {
  icao24: string;
  kind: AircraftKind;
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

// A three.js layer that draws one 3D model per aircraft, chosen by its kind, at its lat/lon, heading and real altitude.
// Height above the ground is stretched like the buildings (see drawnHeightM).
export function createPlanesModelLayer(): PlanesModelLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const templates = new Map<AircraftKind, THREE.Object3D>();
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
    if (!pending) return;
    for (const p of placed) scene.remove(p.object);
    // Planes whose model is still loading appear when it arrives.
    placed = pending.filter((p) => templates.has(p.kind)).map((p) => {
      const object = templates.get(p.kind)!.clone(true);
      object.matrixAutoUpdate = false;
      scene.add(object);
      return {
        icao24: p.icao24,
        kind: p.kind,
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
  const frustum = new THREE.Frustum();
  const sphere = new THREE.Sphere();

  const layer: PlanesModelLayer = {
    id: PLANES_MODEL_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      loadModels((kind, model) => {
        if (removed) return;
        templates.set(kind, model);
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
      frustum.setFromProjectionMatrix(mainMatrix);

      let drawn = 0;
      const canvas = map.getCanvas();
      const mPerPx0 = M_PER_PX_Z0 / 2 ** map.getZoom();
      for (const p of placed) {
        const spec = MODELS[p.kind];
        // Metres per model unit: true size, or bigger when that would be too small to see.
        const minMetresPerUnit = (spec.minPx * mPerPx0 * Math.cos((p.lat * Math.PI) / 180)) / MODEL_LENGTH_UNITS;
        const metresPerUnit = Math.max(spec.lengthM / MODEL_LENGTH_UNITS, minMetresPerUnit);
        // Real altitude, but never so low that slopes and the coarse terrain mesh slice through the model
        // (this is also where ground and no-altitude planes sit).
        const floorM = p.elevationM + metresPerUnit * MODEL_LENGTH_UNITS * spec.floor;
        const heightM = p.altM === null ? floorM : Math.max(drawnHeightM(p.altM, p.elevationM), floorM);
        const merc = maplibregl.MercatorCoordinate.fromLngLat([p.lon, p.lat], heightM);
        const s = metresPerUnit * merc.meterInMercatorCoordinateUnits();
        // Out of view (most are, close in): nothing to place or draw.
        sphere.center.set(merc.x, merc.y, merc.z);
        sphere.radius = s * MODEL_LENGTH_UNITS;
        p.object.visible = frustum.intersectsSphere(sphere);
        if (!p.object.visible) {
          p.screen = null;
          continue;
        }
        drawn++;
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

      if (!drawn) return;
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
