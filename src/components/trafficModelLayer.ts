import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { buildNetwork, lonOf, latOf, ROAD_CLASSES, type RoadFeature } from "@/lib/trafficNetwork";
import { carPose, CAR_LENGTH_M, MAX_CARS, Traffic, type Pose } from "@/lib/trafficSim";

export const TRAFFIC_LAYER = "traffic-3d";
// Below this zoom cars would be a few pixels long, so none are simulated or drawn.
export const TRAFFIC_MIN_ZOOM = 16;

const SOURCE = "openmaptiles";
const M_PER_PX_Z0 = 78271.517;
const CHECK_MS = 400; // how often to look for a reason to rebuild the road network
const FRAME_MS = 25; // about 30 frames a second: the whole 3D map is redrawn for every one
const CAR_WIDTH_M = 1.8;

const PALETTE = ["#f2f2f0", "#1c1d20", "#9ea3a8", "#5b6068", "#2f5d9e", "#a82a2a", "#3f7a4f", "#c9a23a"];

const ROAD_FILTER: maplibregl.FilterSpecification = ["match", ["get", "class"], ROAD_CLASSES, true, false];

// A car built from boxes, 4.3 m long, nose towards +Z, wheels on y=0. Vertex colours give body, glass and
// tyres; the per-car tint multiplies them.
function carGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, hex: string, x: number, y: number, z: number) => {
    g.translate(x, y, z);
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const colours = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(colours, i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    parts.push(g);
  };
  add(new THREE.BoxGeometry(CAR_WIDTH_M, 0.62, CAR_LENGTH_M), "#ffffff", 0, 0.53, 0);
  add(new THREE.BoxGeometry(1.6, 0.5, 2.3), "#ffffff", 0, 1.09, -0.2);
  add(new THREE.BoxGeometry(1.64, 0.26, 2.0), "#27303a", 0, 1.12, -0.2);
  for (const x of [-0.85, 0.85])
    for (const z of [-1.35, 1.35]) add(new THREE.CylinderGeometry(0.32, 0.32, 0.22, 10).rotateZ(Math.PI / 2), "#111111", x, 0.32, z);
  return mergeGeometries(parts);
}

export type TrafficLayer = maplibregl.CustomLayerInterface & { carCount: () => number };

export function createTrafficLayer(): TrafficLayer {
  let map: maplibregl.Map;
  let renderer: THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const traffic = new Traffic();
  let mesh: THREE.InstancedMesh;
  let removed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tilesChanged = true;
  let lastBuild = { x: 0, y: 0, zoom: -1, at: 0 };
  let lastFrame = 0;
  let frame = 0;
  let shown = 0;

  scene.add(new THREE.AmbientLight(0xffffff, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 2.2);
  sun.position.set(-1, -1.5, 2);
  scene.add(sun);

  const mainMatrix = new THREE.Matrix4();
  const shift = new THREE.Matrix4();
  const basis = new THREE.Matrix4();
  const colX = new THREE.Vector3();
  const colY = new THREE.Vector3();
  const colZ = new THREE.Vector3();
  const tint = new THREE.Color();
  const pose: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };

  // Reads the roads in the loaded tiles near the view and hands them to the simulation.
  function rebuild() {
    const centre = map.getCenter();
    const c = maplibregl.MercatorCoordinate.fromLngLat(centre);
    const canvas = map.getCanvas();
    const mPerPx = (M_PER_PX_Z0 / 2 ** map.getZoom()) * Math.cos((centre.lat * Math.PI) / 180);
    // Far enough to cover the screen, however far the map is tilted back.
    const radiusM = Math.min(1200, Math.max(150, Math.hypot(canvas.clientWidth, canvas.clientHeight) * mPerPx * 0.6));
    const dLat = (radiusM * 1.3) / 111320;
    const dLon = dLat / Math.cos((centre.lat * Math.PI) / 180);

    const found: RoadFeature[] = [];
    const all = map.querySourceFeatures(SOURCE, { sourceLayer: "transportation", filter: ROAD_FILTER });
    for (const f of all) {
      const g = f.geometry;
      const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
      for (const line of lines) {
        const coords = line as [number, number][];
        let near = false;
        for (const [lon, lat] of coords)
          if (Math.abs(lon - centre.lng) < dLon && Math.abs(lat - centre.lat) < dLat) {
            near = true;
            break;
          }
        if (!near) continue;
        const p = f.properties;
        found.push({
          cls: p.class,
          subclass: p.subclass,
          access: p.access,
          brunnel: p.brunnel,
          oneway: Number(p.oneway) || 0,
          ramp: Number(p.ramp) || 0,
          coords,
          tile: { z: f._z, x: f._x, y: f._y },
        });
      }
    }
    traffic.setNetwork(buildNetwork(found), { x: c.x, y: c.y, radiusM });
    lastBuild = { x: c.x, y: c.y, zoom: map.getZoom(), at: performance.now() };
    tilesChanged = false;
  }

  // Rebuild after the view has moved a good way, or when more road tiles have arrived.
  function maybeRebuild(now: number) {
    if (now - lastBuild.at < CHECK_MS) return;
    const c = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
    const movedM = Math.hypot(c.x - lastBuild.x, c.y - lastBuild.y) / c.meterInMercatorCoordinateUnits();
    const mPerPx = (M_PER_PX_Z0 / 2 ** map.getZoom()) * Math.cos((map.getCenter().lat * Math.PI) / 180);
    const quarter = Math.hypot(map.getCanvas().clientWidth, map.getCanvas().clientHeight) * mPerPx * 0.15;
    if (lastBuild.zoom < 0 || tilesChanged || movedM > quarter || Math.abs(map.getZoom() - lastBuild.zoom) >= 0.5) rebuild();
  }

  function onSourceData(e: maplibregl.MapSourceDataEvent) {
    if (e.sourceId === SOURCE) tilesChanged = true;
  }

  return {
    id: TRAFFIC_LAYER,
    type: "custom",
    renderingMode: "3d",

    onAdd(m, gl) {
      map = m;
      renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
      renderer.autoClear = false;
      mesh = new THREE.InstancedMesh(
        carGeometry(),
        new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.2 }),
        MAX_CARS,
      );
      mesh.frustumCulled = false;
      mesh.setColorAt(0, tint.set("#ffffff")); // allocates the colour buffer before the first draw
      mesh.count = 0;
      scene.add(mesh);
      m.on("sourcedata", onSourceData);
    },

    onRemove(m) {
      removed = true;
      clearTimeout(timer);
      m.off("sourcedata", onSourceData);
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      renderer.dispose();
    },

    render(_gl, args) {
      if (map.getZoom() < TRAFFIC_MIN_ZOOM) {
        lastFrame = 0;
        shown = 0;
        return;
      }
      const now = performance.now();
      const dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
      lastFrame = now;
      maybeRebuild(now);
      traffic.step(dt);
      frame++;

      const origin = maplibregl.MercatorCoordinate.fromLngLat(map.getCenter());
      mainMatrix.fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
      camera.projectionMatrix.copy(mainMatrix).multiply(shift.makeTranslation(origin.x, origin.y, 0));
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

      let n = 0;
      for (const car of traffic.cars) {
        if (n >= MAX_CARS) break;
        carPose(car, pose, dt);
        // The ground under it, looked up every few frames: cars hardly move between them.
        if (car.h === undefined || (frame + car.id) % 8 === 0) {
          const h = map.queryTerrainElevation([lonOf(pose.x), latOf(pose.y)]);
          if (h != null) car.h = h;
        }
        const perM = car.road.perM * pose.scale;
        const lengthScale = car.len / CAR_LENGTH_M;
        // Model axes in Mercator space (x east, y south, z up): side, up, nose.
        colX.set(-pose.fy * perM, pose.fx * perM, 0);
        colY.set(0, 0, perM);
        colZ.set(pose.fx * perM * lengthScale, pose.fy * perM * lengthScale, 0);
        basis.makeBasis(colX, colY, colZ).setPosition(pose.x - origin.x, pose.y - origin.y, ((car.h ?? 0) + 0.12) * car.road.perM);
        mesh.setMatrixAt(n, basis);
        mesh.setColorAt(n, tint.set(PALETTE[car.colour % PALETTE.length]));
        n++;
      }
      mesh.count = n;
      shown = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

      renderer.resetState();
      renderer.render(scene, camera);

      // Keep the cars moving, without redrawing the whole map faster than they need.
      if (!removed && !timer)
        timer = setTimeout(() => {
          timer = undefined;
          if (!removed) map.triggerRepaint();
        }, FRAME_MS);
    },

    carCount: () => shown,
  };
}
