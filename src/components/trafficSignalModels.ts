import * as THREE from "three";
import { unitsPerMetre } from "@/lib/trafficNetwork";
import { type Arm, type Junction, type JunctionControl } from "@/lib/trafficJunctions";

// Drawing for the traffic lights and signs of lib/trafficJunctions.ts: five instanced meshes in all, however
// many junctions are in view. Signal heads (a post with a three-lamp head, drawn dark) and one lit lamp each
// in the current colour; give way and STOP signs on posts; and the white lines across the road at the stop
// line (solid for lights and STOP, dashed for give way). Models are made in metres and scaled up a little when
// the map is zoomed out, so they still show at the lowest zoom the cars do.

const MAX_HEADS = 400;
const MAX_SIGNS = 400;
const MAX_BARS = 3000;
const REBUILD_MS = 1500;
const MOVE_REBUILD_M = 120; // the view's centre moves this far: pick the nearby junctions again
const HEIGHT_EVERY = 5; // redraws between ground height lookups for each junction (about a second)
const REDRAW_MS = 200;
const LINE_LIFT_M = 0.14; // the white lines sit this far above the ground, to stay clear of the road under them
const NIGHT_DIM = 0.38; // how dim the unlit white lines get at full night (the scene lights dim the solid models)

// Model axes, as for vehicles: +x is the left of the way the thing faces, +y up, +z the way it faces.

class Builder {
  pos: number[] = [];
  col: number[] = [];
  tri(a: number[], b: number[], c: number[], colour: THREE.Color) {
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.col.push(colour.r, colour.g, colour.b);
    }
  }
  quad(a: number[], b: number[], c: number[], d: number[], colour: THREE.Color) {
    this.tri(a, b, c, colour);
    this.tri(a, c, d, colour);
  }
  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, colour: THREE.Color) {
    const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], colour);
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], colour);
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], colour);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], colour);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], colour);
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], colour);
  }
  // A flat polygon facing +z at depth z, round (cx, cy).
  poly(cx: number, cy: number, z: number, pts: [number, number][], colour: THREE.Color) {
    for (let i = 1; i + 1 < pts.length; i++) this.tri([cx + pts[0][0], cy + pts[0][1], z], [cx + pts[i][0], cy + pts[i][1], z], [cx + pts[i + 1][0], cy + pts[i + 1][1], z], colour);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
}

const GREY = new THREE.Color("#7b8187");
const BLACK = new THREE.Color("#1b1d20");
const DIM_RED = new THREE.Color("#4b1512");
const DIM_AMBER = new THREE.Color("#4b3a12");
const DIM_GREEN = new THREE.Color("#12402a");
const SIGN_RED = new THREE.Color("#c4161c");
const WHITE = new THREE.Color("#f3f3ee");
const LAMP = [new THREE.Color("#33ff77"), new THREE.Color("#ffb21c"), new THREE.Color("#ff2a1f")]; // green, amber, red
// Heights of the three lamps in the head, by light (green, amber, red): red at the top.
const LAMP_Y = [2.62, 2.95, 3.28];
const LAMP_Z = 0.2;

function headGeometry(): THREE.BufferGeometry {
  const b = new Builder();
  b.box(0, 1.6, 0, 0.14, 3.2, 0.14, GREY);
  b.box(0, 2.95, 0, 0.44, 1.2, 0.3, BLACK);
  b.box(0, 3.28, 0.16, 0.28, 0.28, 0.04, DIM_RED);
  b.box(0, 2.95, 0.16, 0.28, 0.28, 0.04, DIM_AMBER);
  b.box(0, 2.62, 0.16, 0.28, 0.28, 0.04, DIM_GREEN);
  return b.build();
}

function giveWayGeometry(): THREE.BufferGeometry {
  const b = new Builder();
  b.box(0, 1.25, 0, 0.1, 2.5, 0.1, GREY);
  // A downward-pointing triangle: red, with a smaller white one on it.
  b.poly(0, 2.75, 0.07, [[-0.62, 0.36], [0.62, 0.36], [0, -0.72]], SIGN_RED);
  b.poly(0, 2.75, 0.08, [[-0.4, 0.2], [0.4, 0.2], [0, -0.42]], WHITE);
  return b.build();
}

function stopGeometry(): THREE.BufferGeometry {
  const b = new Builder();
  b.box(0, 1.2, 0, 0.1, 2.4, 0.1, GREY);
  const oct: [number, number][] = Array.from({ length: 8 }, (_, k) => [0.5 * Math.cos(Math.PI / 8 + (k * Math.PI) / 4), 0.5 * Math.sin(Math.PI / 8 + (k * Math.PI) / 4)]);
  b.poly(0, 2.75, 0.07, oct, SIGN_RED);
  b.box(0, 2.75, 0.08, 0.6, 0.12, 0.01, WHITE);
  return b.build();
}

type Item = {
  junction: Junction;
  arm: Arm;
  x: number; // the junction point, Mercator
  y: number;
  perM: number;
  h: number; // ground height there
  halfW: number; // half the road's width, to the kerb on the left of the way cars come
};

export type JunctionView = {
  junctions: Junction[];
  control: JunctionControl;
  centre: { x: number; y: number }; // the view's centre, Mercator
  radiusM: number;
  origin: { x: number; y: number }; // what the scene's positions are relative to, Mercator
  zoom: number;
  night: number; // 0..1
  frame: number;
  groundAt: (x: number, y: number) => number | null;
};

export function createJunctionDisplay(scene: THREE.Scene) {
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide });
  const lampMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  const barMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const lampGeo = new THREE.BoxGeometry(0.42, 0.34, 0.1);
  const barGeo = new THREE.BoxGeometry(1, 1, 1);
  const heads = new THREE.InstancedMesh(headGeometry(), solid, MAX_HEADS);
  const lamps = new THREE.InstancedMesh(lampGeo, lampMat, MAX_HEADS);
  const giveWays = new THREE.InstancedMesh(giveWayGeometry(), solid, MAX_SIGNS);
  const stops = new THREE.InstancedMesh(stopGeometry(), solid, MAX_SIGNS);
  const bars = new THREE.InstancedMesh(barGeo, barMat, MAX_BARS);
  const all = [heads, lamps, giveWays, stops, bars];
  for (const m of all) {
    m.frustumCulled = false;
    m.count = 0;
    m.visible = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(m);
  }
  lamps.setColorAt(0, LAMP[0]);

  let items: Item[] = [];
  let source: Junction[] | null = null;
  let builtAt = -Infinity;
  let builtCentre = { x: Infinity, y: Infinity };
  const m4 = new THREE.Matrix4();
  const cx = new THREE.Vector3();
  const cy = new THREE.Vector3();
  const cz = new THREE.Vector3();

  function rebuild(v: JunctionView, now: number) {
    source = v.junctions;
    builtAt = now;
    builtCentre = { ...v.centre };
    const next: Item[] = [];
    const perM0 = unitsPerMetre(v.centre.y);
    const reach = (v.radiusM * 1.05 + 30) * perM0;
    for (const j of v.junctions) {
      if (Math.abs(j.x - v.centre.x) > reach || Math.abs(j.y - v.centre.y) > reach) continue;
      if (Math.hypot(j.x - v.centre.x, j.y - v.centre.y) > reach) continue;
      // A junction on a bridge stands on the deck, not the ground: left out (the deck has no height here).
      if (j.arms.some((a) => a.road.bridge)) continue;
      const old = items.find((it) => it.junction === j);
      for (const arm of j.arms) {
        if (!arm.inbound) continue;
        if (j.kind === "signal" || arm.yields) {
          next.push({ junction: j, arm, x: j.x, y: j.y, perM: arm.road.perM, h: old?.h ?? NaN, halfW: arm.road.width / 2 });
        }
      }
    }
    next.sort((a, b) => Math.hypot(a.x - v.centre.x, a.y - v.centre.y) - Math.hypot(b.x - v.centre.x, b.y - v.centre.y));
    items = next;
  }

  // One model at a place on the ground, facing along (fx, fy), scaled by k metres-to-metres.
  function place(mesh: THREE.InstancedMesh, n: number, px: number, py: number, pz: number, fx: number, fy: number, k: number, perM: number) {
    const s = perM * k;
    cx.set(fy * s, -fx * s, 0);
    cy.set(0, 0, s);
    cz.set(fx * s, fy * s, 0);
    m4.makeBasis(cx, cy, cz).setPosition(px, py, pz);
    mesh.setMatrixAt(n, m4);
  }

  // What is drawn stays put from frame to frame, so it is set again only when the view changes, or often enough for
  // the lights (the shortest is amber, 3 s).
  let drawnAt = -Infinity;
  let drawnView = "";
  let draws = 0;

  function update(v: JunctionView) {
    const now = performance.now();
    const rebuilt = source !== v.junctions || now - builtAt > REBUILD_MS || Math.hypot(v.centre.x - builtCentre.x, v.centre.y - builtCentre.y) / unitsPerMetre(v.centre.y) > MOVE_REBUILD_M;
    const view = `${v.origin.x} ${v.origin.y} ${v.zoom}`;
    if (!rebuilt && view === drawnView && now - drawnAt < REDRAW_MS) return;
    if (rebuilt) rebuild(v, now);
    drawnAt = now;
    drawnView = view;
    draws++;

    // How much bigger than life: lights and lines would be a pixel or two across at the lowest zoom.
    const k = Math.min(3.2, Math.max(1.25, 1.4 * 2 ** (18 - v.zoom)));
    const kLine = Math.min(3.6, Math.max(1, 1.6 * 2 ** (17.5 - v.zoom)));
    let nHeads = 0;
    let nGive = 0;
    let nStop = 0;
    let nBars = 0;
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      if (Number.isNaN(it.h) || (draws + idx) % HEIGHT_EVERY === 0) {
        const g = v.groundAt(it.x, it.y);
        if (g != null) it.h = g;
        else if (Number.isNaN(it.h)) continue; // no terrain here yet
      }
      const { arm, junction: j, perM } = it;
      const bx = arm.bx;
      const by = arm.by;
      // Left of the way cars come (they head -b): (-by, bx). Metres from the junction point.
      const lx = -by;
      const ly = bx;
      const r = j.r;
      const twoWay = arm.road.oneway === 0;
      const w = arm.road.width;
      const ox = it.x - v.origin.x;
      const oy = it.y - v.origin.y;
      const z = it.h * perM;

      // The line across the lane(s) cars use, just past where their fronts stop.
      const lat0 = twoWay ? 0.2 : -w / 2 + 0.3;
      const lat1 = twoWay ? w / 2 - 0.2 : w / 2 - 0.3;
      const lineD = 0.42 * kLine; // depth of the line
      if (j.kind === "signal" || arm.yields === "stop") {
        const mid = (lat0 + lat1) / 2;
        const len = lat1 - lat0;
        if (nBars < MAX_BARS) {
          cx.set(lx * len * perM, ly * len * perM, 0); // along the line, across the road
          cy.set(0, 0, 0.02 * perM);
          cz.set(bx * lineD * perM, by * lineD * perM, 0);
          m4.makeBasis(cx, cy, cz).setPosition(ox + (bx * r + lx * mid) * perM, oy + (by * r + ly * mid) * perM, z + LINE_LIFT_M * perM);
          bars.setMatrixAt(nBars++, m4);
        }
      } else if (arm.yields === "give-way") {
        // Dashes: 0.7 m long, a metre apart, across the lane.
        const dash = 0.7 * kLine;
        const pitch = 1.5 * kLine;
        const span = lat1 - lat0;
        const count = Math.max(2, Math.floor(span / pitch));
        for (let d = 0; d < count && nBars < MAX_BARS; d++) {
          const c = lat0 + (span * (d + 0.5)) / count;
          cx.set(lx * dash * perM, ly * dash * perM, 0);
          cy.set(0, 0, 0.02 * perM);
          cz.set(bx * lineD * 0.8 * perM, by * lineD * 0.8 * perM, 0);
          m4.makeBasis(cx, cy, cz).setPosition(ox + (bx * r + lx * c) * perM, oy + (by * r + ly * c) * perM, z + LINE_LIFT_M * perM);
          bars.setMatrixAt(nBars++, m4);
        }
      }

      // The post: left kerb, just beyond the line.
      const kerb = w / 2 + 0.9 * k;
      const px = ox + (bx * (r + 0.6 * k) + lx * kerb) * perM;
      const py = oy + (by * (r + 0.6 * k) + ly * kerb) * perM;
      if (j.kind === "signal") {
        if (nHeads >= MAX_HEADS) continue;
        place(heads, nHeads, px, py, z, bx, by, k, perM);
        const light = v.control.lightOf(j, arm);
        // Lamp: where the lit one is, in the colour of the light.
        const s = perM * k;
        cx.set(by * s, -bx * s, 0);
        cy.set(0, 0, s);
        cz.set(bx * s, by * s, 0);
        m4.makeBasis(cx, cy, cz).setPosition(px + bx * LAMP_Z * s, py + by * LAMP_Z * s, z + LAMP_Y[light] * s);
        lamps.setMatrixAt(nHeads, m4);
        lamps.setColorAt(nHeads, LAMP[light]);
        nHeads++;
      } else if (arm.yields === "stop") {
        if (nStop < MAX_SIGNS) place(stops, nStop++, px, py, z, bx, by, k, perM);
      } else if (arm.yields) {
        if (nGive < MAX_SIGNS) place(giveWays, nGive++, px, py, z, bx, by, k, perM);
      }
    }
    for (const [mesh, n] of [[heads, nHeads], [lamps, nHeads], [giveWays, nGive], [stops, nStop], [bars, nBars]] as [THREE.InstancedMesh, number][]) {
      mesh.count = n;
      mesh.visible = n > 0;
      if (n) mesh.instanceMatrix.needsUpdate = true;
    }
    if (nHeads && lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
    // The white lines are unlit, so dimmed by hand at night as the scene lights dim the solid models.
    barMat.color.setScalar(1 - (1 - NIGHT_DIM) * v.night);
  }

  function dispose() {
    for (const m of all) {
      scene.remove(m);
      m.dispose();
    }
    heads.geometry.dispose();
    giveWays.geometry.dispose();
    stops.geometry.dispose();
    lampGeo.dispose();
    barGeo.dispose();
    solid.dispose();
    lampMat.dispose();
    barMat.dispose();
  }

  return { update, dispose, itemCount: () => items.length };
}
