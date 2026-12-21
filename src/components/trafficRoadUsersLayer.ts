import * as THREE from "three";
import type { Network } from "@/lib/trafficNetwork";
import type { Car, Region, SpawnCheck } from "@/lib/trafficSim";
import { MAX_PEDS, PED_MIN_ZOOM, Pedestrians, pedPose, type PedPose } from "@/lib/trafficPedestrians";
import { MAX_TRAMS, sectionPose, TRAM_SECTIONS, Trams, type TramNetwork, type TramPose } from "@/lib/trafficTrams";
import { buildPedestrianGeometry, buildTramGeometries, PED_COLOURS, pedestrianMaterial } from "./roadUserModels";

// The pedestrians and trams, drawn beside the cars by trafficModelLayer.ts. Everything here is instanced
// (one draw call for all the walkers, three for all the trams), reuses its scratch objects, and does no
// allocation per frame. The layer owns the scene and the map; this owns the two simulations and their meshes.

const HEIGHT_EVERY = 20; // frames between ground-height lookups for each walker or tram section
const HEIGHT_EASE_PER_S = 4;
const PED_SCALE = 1.12; // walkers are a little bigger than life, so they read from the air
const GAIT_PER_M = 5.2; // radians of leg swing per metre walked
const MAINTAIN_MS = 600;

// The view the layer was drawn with, per frame.
export type RoadUsersFrame = {
  dt: number;
  frame: number;
  zoom: number;
  origin: { x: number; y: number };
  groundAt: (x: number, y: number) => number | null; // the terrain height in metres at a Mercator point
};

export class RoadUsers {
  readonly pedestrians = new Pedestrians();
  readonly trams = new Trams();
  private pedMesh: THREE.InstancedMesh;
  private pedMaterial: THREE.MeshStandardMaterial;
  private gait: THREE.InstancedBufferAttribute;
  private tramMeshes: THREE.InstancedMesh[] = [];
  private lastMaintain = -Infinity;
  private pedPose: PedPose = { x: 0, y: 0, fx: 0, fy: 0 };
  private tramPose: TramPose = { x: 0, y: 0, fx: 0, fy: 0 };
  private basis = new THREE.Matrix4();
  private colX = new THREE.Vector3();
  private colY = new THREE.Vector3();
  private colZ = new THREE.Vector3();
  private tint = new THREE.Color();
  private drawn = { peds: 0, trams: 0 };

  // lampMaterial: the cars' lamp-glow material, which trams use for their head and tail lamps.
  constructor(scene: THREE.Scene, lampMaterial: THREE.Material) {
    this.pedMaterial = pedestrianMaterial();
    const geometry = buildPedestrianGeometry();
    this.gait = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PEDS * 2), 2);
    this.gait.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("gait", this.gait);
    this.pedMesh = new THREE.InstancedMesh(geometry, this.pedMaterial, MAX_PEDS);
    this.pedMesh.frustumCulled = false;
    this.pedMesh.setColorAt(0, PED_COLOURS[0]); // allocates the colour buffer before the first draw
    this.pedMesh.count = 0;
    this.pedMesh.visible = false;
    scene.add(this.pedMesh);

    const parts = buildTramGeometries();
    for (const [g, per] of [[parts.front, 1], [parts.mid, TRAM_SECTIONS - 2], [parts.rear, 1]] as const) {
      // The lamp shader reads a per-instance brake level; trams have none.
      g.setAttribute("brake", new THREE.InstancedBufferAttribute(new Float32Array(MAX_TRAMS * per), 1));
      const mesh = new THREE.InstancedMesh(g, lampMaterial, MAX_TRAMS * per);
      mesh.frustumCulled = false;
      mesh.setColorAt(0, this.tint.setHex(0xffffff));
      mesh.count = 0;
      mesh.visible = false;
      scene.add(mesh);
      this.tramMeshes.push(mesh);
    }
  }

  // The cars stop for walkers on a crossing: this is what Traffic.crossings takes.
  get crossings() {
    return this.pedestrians;
  }

  get count() {
    return this.drawn;
  }

  setNetwork(net: Network, tramNet: TramNetwork) {
    this.pedestrians.setNetwork(net);
    this.trams.setNetwork(tramNet);
    this.lastMaintain = -Infinity;
  }

  // Keeps the walkers and trams in step with where the view is. Walkers only exist from PED_MIN_ZOOM in.
  maintain(now: number, region: Region, zoom: number, canSpawn: SpawnCheck) {
    if (now - this.lastMaintain < MAINTAIN_MS) return;
    this.lastMaintain = now;
    if (zoom < PED_MIN_ZOOM) this.pedestrians.clear();
    else this.pedestrians.maintain(region, canSpawn);
    this.trams.maintain(region, canSpawn);
  }

  step(dt: number, cars: readonly Car[], zoom: number) {
    if (zoom >= PED_MIN_ZOOM) this.pedestrians.step(dt, cars);
    this.trams.step(dt, cars);
  }

  // Sets the instance matrices from the simulations' state.
  draw(f: RoadUsersFrame) {
    const { colX, colY, colZ, basis } = this;
    const origin = f.origin;
    // Walkers
    const peds = f.zoom >= PED_MIN_ZOOM ? this.pedestrians.peds : [];
    let n = 0;
    for (const p of peds) {
      if (n >= MAX_PEDS) break;
      pedPose(p, this.pedPose, f.dt);
      const pose = this.pedPose;
      this.height(p, pose.x, pose.y, f);
      const perM = p.road.perM;
      const size = perM * PED_SCALE * p.scale;
      // Left of a heading (fx, fy) in x-east, y-south space is (fy, -fx): the model's +x.
      colX.set(pose.fy * size, -pose.fx * size, 0);
      colY.set(0, 0, size);
      colZ.set(pose.fx * size, pose.fy * size, 0);
      basis.makeBasis(colX, colY, colZ).setPosition(pose.x - origin.x, pose.y - origin.y, ((p.h ?? 0) + 0.05) * perM);
      this.pedMesh.setMatrixAt(n, basis);
      this.pedMesh.setColorAt(n, PED_COLOURS[p.colour % PED_COLOURS.length]);
      this.gait.array[n * 2] = p.walked * GAIT_PER_M;
      this.gait.array[n * 2 + 1] = p.v > 0.05 ? 1 : 0;
      n++;
    }
    this.pedMesh.count = n;
    this.pedMesh.visible = n > 0;
    if (n > 0) {
      this.pedMesh.instanceMatrix.needsUpdate = true;
      if (this.pedMesh.instanceColor) this.pedMesh.instanceColor.needsUpdate = true;
      this.gait.needsUpdate = true;
    }
    this.drawn.peds = n;

    // Trams: three instanced meshes, the front, middle and rear section of every tram.
    let t = 0;
    for (const tram of this.trams.trams) {
      if (t >= MAX_TRAMS) break;
      const perM = tram.line.perM;
      this.tint.setHex(tram.colour);
      for (let k = 0; k < TRAM_SECTIONS; k++) {
        sectionPose(tram, k, this.tramPose);
        const pose = this.tramPose;
        // The ground under this section, looked up every so often and followed a little each frame.
        if (f.dt >= 0.1 || Number.isNaN(tram.gs[k]) || (f.frame + tram.id * 7 + k * 5) % HEIGHT_EVERY === 0) {
          const h = f.groundAt(pose.x, pose.y);
          if (h != null) tram.gs[k] = h;
        }
        if (!Number.isNaN(tram.gs[k]))
          tram.hs[k] = f.dt >= 0.1 || Number.isNaN(tram.hs[k]) ? tram.gs[k] : tram.hs[k] + (tram.gs[k] - tram.hs[k]) * (1 - Math.exp(-f.dt * HEIGHT_EASE_PER_S));
        colX.set(pose.fy * perM, -pose.fx * perM, 0);
        colY.set(0, 0, perM);
        colZ.set(pose.fx * perM, pose.fy * perM, 0);
        basis.makeBasis(colX, colY, colZ).setPosition(pose.x - origin.x, pose.y - origin.y, ((Number.isNaN(tram.hs[k]) ? 0 : tram.hs[k]) + 0.05) * perM);
        // The front and rear sections have a mesh each; every middle section shares the third.
        const mesh = this.tramMeshes[k === 0 ? 0 : k === TRAM_SECTIONS - 1 ? 2 : 1];
        const at = k === 0 || k === TRAM_SECTIONS - 1 ? t : t * (TRAM_SECTIONS - 2) + (k - 1);
        mesh.setMatrixAt(at, basis);
        mesh.setColorAt(at, this.tint);
      }
      t++;
    }
    const mids = t * (TRAM_SECTIONS - 2);
    this.tramMeshes.forEach((mesh, i) => {
      mesh.count = i === 1 ? mids : t;
      mesh.visible = mesh.count > 0;
      if (!mesh.count) return;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    });
    this.drawn.trams = t;
  }

  private height(p: { id: number; h?: number; groundH?: number }, x: number, y: number, f: RoadUsersFrame) {
    if (f.dt >= 0.1 || p.groundH === undefined || (f.frame + p.id) % HEIGHT_EVERY === 0) {
      const h = f.groundAt(x, y);
      if (h != null) p.groundH = h;
    }
    if (p.groundH !== undefined) p.h = f.dt >= 0.1 || p.h === undefined ? p.groundH : p.h + (p.groundH - p.h) * (1 - Math.exp(-f.dt * HEIGHT_EASE_PER_S));
  }

  dispose() {
    this.pedMesh.geometry.dispose();
    this.pedMaterial.dispose();
    for (const m of this.tramMeshes) m.geometry.dispose();
  }
}
