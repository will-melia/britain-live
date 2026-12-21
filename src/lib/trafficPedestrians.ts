// Simulated pedestrians walking the pavements beside the roads the cars drive on. Pure code, so it can be tested.
//
// They are an illustration, like the cars: no feed behind them. They only exist near the camera (the layer
// calls maintain with the view's region), at most MAX_PEDS of them, separate from the car limit. A walker is
// on a road and a pavement side, offset beyond the carriageway, and follows the road's line. At the end of
// the road it carries on along one of the roads there, keeping to its side of the way it is going. At a
// junction some of them cross the road they turn onto: they walk to the crossing place a few metres up it,
// wait at the kerb until no car is coming (or give up after WAIT_MAX_S and walk on), then cross at a steady
// pace. While they are on the carriageway the cars stop short of them (CrossingSource, asked by Traffic.step).
// A crossing takes the time it takes and cars only ever wait for that, so nothing can lock up: a walker
// never waits for a car that is itself waiting for the walker.

import { refsAt, type Network, type Road } from "./trafficNetwork.ts";
import { pointAt, type Car, type Region, type Rng, type SpawnCheck } from "./trafficSim.ts";
import { CROSSING_HALF_M, type CrossingSource } from "./trafficRoadUsers.ts";

export const MAX_PEDS = 300;
// Walkers are tiny from far off, so there are none below this map zoom, and they stay within this of the view.
export const PED_MIN_ZOOM = 17;
export const PED_RADIUS_M = 280;
const PAVEMENT_M = 1.1; // the walker's line is this far beyond the edge of the carriageway
const OFFSET_PER_S = 1.2; // how fast a walker eases to its pavement line after changing road
const SETTLE_PER_S = 3; // how fast a leftover sideways jump fades out
const TURN_PER_S = 9;
const WALK_SPEED: [number, number] = [1.1, 1.6]; // m/s
const CROSS_SPEED = 1.4; // m/s, across the road
const CROSS_P = 0.3; // the share of walkers at a junction who cross rather than carry on
const CROSS_MAX_ROAD_M = 14; // they do not cross wider roads than this
const CROSS_SETBACK_M = 2.5; // the crossing is this far from the junction, beyond the junction box
const WAIT_MAX_S = 8; // a walker gives up waiting for a gap after this long
const LOOK_EVERY_S = 0.25;
const STOP_DECEL = 3; // m/s², what a walker assumes a car can stop at, to judge a gap
const BACK_P = 0.1; // the weight of turning back along the road it came, against any other way on

// Walkers per kilometre of road, both pavements together, in built-up areas. No motorways and trunk roads (no
// pavement), and no service roads (car parks and yards).
const DENSITY: Record<string, number> = { primary: 34, secondary: 46, tertiary: 40, minor: 28 };

export const walkable = (road: Road) => DENSITY[road.cls] !== undefined && !road.bridge;

// Built up or not: how much road, other than motorways, trunk roads and service roads, lies in the 3 by 3 cells
// of URBAN_CELL_M around a point. A street in a town centre has several kilometres of road in that square, a
// village a few hundred metres. The roads loaded around the view are all there is to look at, so a point near
// the edge of them reads as less built up than it is; the walkers are only near the middle.
const URBAN_CELL_M = 120;
const URBAN_MIN_ROAD_M = 900;
export type UrbanGrid = { cell: number; metres: Map<number, number> };
const gridKey = (ix: number, iy: number) => ix * 1048576 + iy;

export function buildUrbanGrid(net: Network): UrbanGrid {
  const cell = (net.roads[0]?.perM ?? 4e-8) * URBAN_CELL_M;
  const metres = new Map<number, number>();
  for (const r of net.roads) {
    if (r.cls === "motorway" || r.cls === "trunk" || r.cls === "service") continue;
    for (let i = 0; i + 1 < r.xs.length; i++) {
      const len = r.cum[i + 1] - r.cum[i];
      const k = gridKey(Math.floor((r.xs[i] + r.xs[i + 1]) / 2 / cell), Math.floor((r.ys[i] + r.ys[i + 1]) / 2 / cell));
      metres.set(k, (metres.get(k) ?? 0) + len);
    }
  }
  return { cell, metres };
}

export function isUrban(grid: UrbanGrid, x: number, y: number): boolean {
  const ix = Math.floor(x / grid.cell);
  const iy = Math.floor(y / grid.cell);
  let total = 0;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) total += grid.metres.get(gridKey(ix + dx, iy + dy)) ?? 0;
  return total >= URBAN_MIN_ROAD_M;
}

export type PedState = "walk" | "wait" | "cross";
export type Ped = {
  id: number;
  road: Road;
  s: number; // metres from the start of the road
  dir: 1 | -1; // 1 = towards the end of the road
  side: 1 | -1; // which pavement: 1 = left of the road's own forward direction
  off: number; // metres left of the road line (forward direction), eased to the pavement line
  v: number; // walking speed, m/s (the speed it is walking now: 0 while it waits)
  pace: number; // its own walking speed
  state: PedState;
  timer: number; // seconds spent waiting
  look: number; // seconds until it looks for a gap again
  crossAt?: number; // where along the road it means to cross
  crossFrom: number; // while crossing: the offsets it goes between
  crossTo: number;
  crossT: number; // 0..1 across
  walked: number; // metres walked so far, for the swing of its legs
  colour: number; // 0..7, an index into the layer's palette
  scale: number; // a little taller or shorter than average
  jx: number; // a jump still to be smoothed away, in metres east and south
  jy: number;
  hx?: number; // the heading it is drawn with
  hy?: number;
  h?: number; // ground height it is drawn at, kept by the layer
  groundH?: number;
};

export type PedPose = { x: number; y: number; fx: number; fy: number };

const A: [number, number] = [0, 0];
const B: [number, number] = [0, 0];

// Where the walker is on the road's line (no sideways offset), and the road's forward heading there.
function baseAt(road: Road, s: number, out: PedPose): PedPose {
  pointAt(road, s - 1.5, A);
  pointAt(road, s + 1.5, B);
  let fx = B[0] - A[0];
  let fy = B[1] - A[1];
  const l = Math.hypot(fx, fy) || 1;
  fx /= l;
  fy /= l;
  pointAt(road, s, A);
  out.x = A[0];
  out.y = A[1];
  out.fx = fx;
  out.fy = fy;
  return out;
}

// Where to draw the walker: on its pavement line (or part way across the road), facing the way it walks. dt is
// the time since the last draw, to ease the heading round corners.
export function pedPose(p: Ped, out: PedPose, dt = 0): PedPose {
  baseAt(p.road, p.s, out);
  const perM = p.road.perM;
  // Left of the road's forward heading (fx, fy) in x-east, y-south space is (fy, -fx).
  const lx = out.fy;
  const ly = -out.fx;
  let hx = out.fx * p.dir;
  let hy = out.fy * p.dir;
  if (p.state === "cross") {
    const sign = Math.sign(p.crossTo - p.crossFrom);
    hx = lx * sign;
    hy = ly * sign;
  } else if (p.state === "wait") {
    // Faces across the road, towards where it will go.
    const sign = -p.side;
    hx = lx * sign;
    hy = ly * sign;
  }
  out.x += lx * p.off * perM + p.jx * perM;
  out.y += ly * p.off * perM + p.jy * perM;
  if (p.hx !== undefined && p.hy !== undefined && dt > 0) {
    const k = 1 - Math.exp(-dt * TURN_PER_S);
    let nx = p.hx + (hx - p.hx) * k;
    let ny = p.hy + (hy - p.hy) * k;
    const l = Math.hypot(nx, ny);
    // Turning right round (opposite headings): pick a way, so it does not stall facing nowhere.
    if (l < 0.05) {
      nx = -hy;
      ny = hx;
    } else {
      nx /= l;
      ny /= l;
    }
    hx = nx;
    hy = ny;
  }
  p.hx = hx;
  p.hy = hy;
  out.fx = hx;
  out.fy = hy;
  return out;
}

const pavementOffset = (road: Road, side: 1 | -1) => side * (road.drawWidth / 2 + PAVEMENT_M);

type Zone = { s: number; n: number }; // a place on a road where n walkers are crossing

export class Pedestrians implements CrossingSource {
  peds: Ped[] = [];
  net: Network | null = null;
  private grid: UrbanGrid = { cell: 1, metres: new Map() };
  private urban = new Map<number, boolean>(); // road n -> built up
  private zones = new Map<number, Zone[]>(); // road n -> the crossings in use on it
  private cars: readonly Car[] = [];
  private nextId = 1;
  private rng: Rng;
  private filled = false;
  private pose: PedPose = { x: 0, y: 0, fx: 0, fy: 0 };

  constructor(rng: Rng = Math.random) {
    this.rng = rng;
  }

  // Swap in a network. Walkers on roads still in it carry on; the rest are dropped (they are far off).
  setNetwork(net: Network, region?: Region, canSpawn?: SpawnCheck) {
    this.net = net;
    this.grid = buildUrbanGrid(net);
    this.urban.clear();
    this.zones.clear();
    this.peds = this.peds.filter((p) => {
      const n = net.byId.get(p.road.id);
      if (!n || Math.abs(n.length - p.road.length) > 0.05) return false;
      p.road = n;
      if (p.state === "cross") this.addZone(p);
      return true;
    });
    if (region) this.maintain(region, canSpawn);
  }

  // Empties the street, when the view is too far out to see walkers.
  clear() {
    this.peds.length = 0;
    this.zones.clear();
    this.filled = false;
  }

  private isUrbanRoad(road: Road): boolean {
    let u = this.urban.get(road.n);
    if (u === undefined) {
      const mid = pointAt(road, road.length / 2, [0, 0]);
      u = isUrban(this.grid, mid[0], mid[1]);
      this.urban.set(road.n, u);
    }
    return u;
  }

  // Drops walkers that have drifted far from the view and tops the rest up towards the number the pavements
  // near the view call for, up to MAX_PEDS. After the first fill, new walkers only appear where canSpawn
  // allows (off screen).
  maintain(region: Region, canSpawn?: SpawnCheck) {
    const net = this.net;
    if (!net) return;
    const radius = Math.min(PED_RADIUS_M, region.radiusM);
    this.peds = this.peds.filter((p) => {
      const keep = this.distanceM(p.road, p.s, region) <= radius * 1.5;
      if (!keep && p.state === "cross") this.removeZone(p);
      return keep;
    });
    const roads: Road[] = [];
    const weights: number[] = [];
    let total = 0;
    for (const r of net.roads) {
      if (!walkable(r)) continue;
      const [x0, y0, x1, y1] = r.box;
      const dx = Math.max(x0 - region.x, 0, region.x - x1);
      const dy = Math.max(y0 - region.y, 0, region.y - y1);
      if (Math.hypot(dx, dy) / r.perM > radius) continue;
      if (!this.isUrbanRoad(r)) continue;
      total += (r.length / 1000) * DENSITY[r.cls];
      roads.push(r);
      weights.push(total);
    }
    const target = Math.min(MAX_PEDS, Math.round(total));
    if (this.peds.length < target * 0.5) this.filled = false;
    const check = this.filled ? canSpawn : undefined;
    let want = target - this.peds.length;
    for (let tries = 0; want > 0 && tries < want * 3 + 20; tries++) {
      const pick = this.rng() * total;
      let lo = 0;
      let hi = weights.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (weights[mid] < pick) lo = mid + 1;
        else hi = mid;
      }
      if (this.spawn(roads[lo], check)) want--;
    }
    if (target > 0 && this.peds.length >= target * 0.9) this.filled = true;
  }

  private distanceM(road: Road, s: number, region: Region) {
    const p = pointAt(road, s, [0, 0]);
    return Math.hypot(p[0] - region.x, p[1] - region.y) / road.perM;
  }

  private spawn(road: Road, canSpawn?: SpawnCheck): Ped | null {
    const s = this.rng() * road.length;
    const side: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
    const dir: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
    if (canSpawn) {
      const p = pointAt(road, s, [0, 0]);
      if (!canSpawn(p[0], p[1])) return null;
    }
    const pace = WALK_SPEED[0] + this.rng() * (WALK_SPEED[1] - WALK_SPEED[0]);
    const ped: Ped = {
      id: this.nextId++,
      road,
      s,
      dir,
      side,
      off: pavementOffset(road, side),
      v: pace,
      pace,
      state: "walk",
      timer: 0,
      look: 0,
      crossFrom: 0,
      crossTo: 0,
      crossT: 0,
      walked: this.rng() * 10,
      colour: Math.floor(this.rng() * 8),
      scale: 0.94 + this.rng() * 0.14,
      jx: 0,
      jy: 0,
    };
    this.peds.push(ped);
    return ped;
  }

  private addZone(p: Ped) {
    let list = this.zones.get(p.road.n);
    if (!list) this.zones.set(p.road.n, (list = []));
    const z = list.find((o) => Math.abs(o.s - p.s) < 0.5);
    if (z) z.n++;
    else list.push({ s: p.s, n: 1 });
  }

  private removeZone(p: Ped) {
    const list = this.zones.get(p.road.n);
    const z = list?.find((o) => Math.abs(o.s - p.s) < 0.5);
    if (!list || !z) return;
    if (--z.n <= 0) list.splice(list.indexOf(z), 1);
    if (!list.length) this.zones.delete(p.road.n);
  }

  // How far a car's front is from the nearest crossing in use ahead of it, on its road or the one it turns onto
  // next, as the gap to a stopped obstacle just short of the crossing. Infinity if there is none, or the car is
  // already on it (it clears it: the walker only stepped out once it was empty).
  gapFor(car: Car): number {
    if (!this.zones.size) return Infinity;
    let best = Infinity;
    const here = this.zones.get(car.road.n);
    if (here)
      for (const z of here) {
        const near = (z.s - car.s) * car.dir - car.len / 2 - CROSSING_HALF_M;
        if (near > -0.5 && near < 80 && near - 0.5 < best) best = near - 0.5;
      }
    const n = car.next;
    if (n) {
      const next = this.zones.get(n.road.n);
      if (next) {
        const remaining = car.dir === 1 ? car.road.length - car.s : car.s;
        if (remaining < 60)
          for (const z of next) {
            const near = remaining - car.len / 2 + (z.s - n.road.cum[n.i]) * n.dir - CROSSING_HALF_M;
            if (near > -0.5 && near < 80 && near - 0.5 < best) best = near - 0.5;
          }
      }
    }
    return best === Infinity ? Infinity : Math.max(0.2, best);
  }

  // Is the crossing place on this road empty of cars, and are none coming that could not stop for it?
  private roadClear(road: Road, s: number): boolean {
    for (const c of this.cars) {
      let ahead: number; // how far the crossing place is in front of the car's middle
      if (c.road === road) ahead = (s - c.s) * c.dir;
      else if (c.next?.road === road) {
        const remaining = c.dir === 1 ? c.road.length - c.s : c.s;
        if (remaining > 40) continue;
        ahead = remaining + (s - road.cum[c.next.i]) * c.next.dir;
      } else continue;
      const reach = c.len / 2 + CROSSING_HALF_M;
      if (ahead < -reach - 1) continue; // already past
      if (ahead < reach + 1 || ahead < reach + (c.v * c.v) / (2 * STOP_DECEL) + 2) return false;
    }
    return true;
  }

  // The roads (and which way along them) a walker can take from this end of a road.
  private exitsFrom(road: Road, dir: 1 | -1, out: { road: Road; i: number; dir: 1 | -1; w: number }[]): number {
    out.length = 0;
    const end = dir === 1 ? road.cum.length - 1 : 0;
    let arms = 0;
    for (const ref of refsAt(this.net!, road.xs[end], road.ys[end])) {
      const r = ref.road;
      arms += ref.i > 0 && ref.i < r.cum.length - 1 ? 2 : 1;
      if (!walkable(r)) continue;
      for (const d of [1, -1] as const) {
        if (d === 1 && ref.i >= r.cum.length - 1) continue;
        if (d === -1 && ref.i <= 0) continue;
        const back = r === road && ref.i === end && d === -dir;
        out.push({ road: r, i: ref.i, dir: d, w: back ? BACK_P : 1 });
      }
    }
    return arms;
  }

  private choices: { road: Road; i: number; dir: 1 | -1; w: number }[] = [];

  // The walker ran off the end of its road: on to another one, or across it, or (nowhere to go) back.
  private pass(p: Ped): boolean {
    const road = p.road;
    const atEnd = p.s > road.length;
    const over = atEnd ? p.s - road.length : -p.s;
    const arms = this.exitsFrom(road, p.dir, this.choices);
    let sum = 0;
    for (const c of this.choices) sum += c.w;
    if (!this.choices.length) {
      // A dead end: turn round, keeping to the same pavement.
      p.s = atEnd ? road.length : 0;
      p.dir = (p.dir * -1) as 1 | -1;
      return false;
    }
    let pick = this.rng() * sum;
    let next = this.choices[this.choices.length - 1];
    for (const c of this.choices) {
      pick -= c.w;
      if (pick < 0) {
        next = c;
        break;
      }
    }
    const travelSide = p.side * p.dir; // left (1) or right (-1) of the way it is going
    const r = next.road;
    this.shift(p, () => {
      p.road = r;
      p.dir = next.dir;
      p.side = (travelSide * next.dir) as 1 | -1;
      p.s = r.cum[next.i] + next.dir * over;
      p.crossAt = undefined;
      // At a junction, some cross the road they are turning onto, a little way up it.
      const setback = Math.max(CROSS_SETBACK_M + 3, r.drawWidth / 2 + CROSS_SETBACK_M);
      if (arms >= 3 && r.drawWidth <= CROSS_MAX_ROAD_M && this.rng() < CROSS_P) {
        const at = r.cum[next.i] + next.dir * setback;
        if (at > 1 && at < r.length - 1) p.crossAt = at;
      }
    });
    return true;
  }

  // Runs a change that moves the walker to another road line, and fades out the jump it would cause.
  private shift(p: Ped, change: () => void) {
    const pose = this.pose;
    const oldRoad = p.road;
    baseAt(oldRoad, p.s, pose);
    const ax = pose.x + pose.fy * p.off * oldRoad.perM;
    const ay = pose.y - pose.fx * p.off * oldRoad.perM;
    change();
    baseAt(p.road, p.s, pose);
    const bx = pose.x + pose.fy * p.off * p.road.perM;
    const by = pose.y - pose.fx * p.off * p.road.perM;
    p.jx += (ax - bx) / oldRoad.perM;
    p.jy += (ay - by) / oldRoad.perM;
  }

  // One step. cars: the vehicles on the roads, to see who is coming at a crossing.
  step(dt: number, cars: readonly Car[]) {
    if (dt <= 0 || !this.net) return;
    this.cars = cars;
    const settle = Math.exp(-dt * SETTLE_PER_S);
    for (const p of this.peds) {
      p.jx *= settle;
      p.jy *= settle;
      if (p.state === "walk") {
        p.v = p.pace;
        p.s += p.dir * p.v * dt;
        p.walked += p.v * dt;
        if (p.crossAt !== undefined && (p.s - p.crossAt) * p.dir >= 0) {
          // At the kerb: stop and look.
          p.s = p.crossAt;
          p.state = "wait";
          p.timer = 0;
          p.look = 0;
          p.v = 0;
        } else {
          for (let hops = 0; hops < 3 && (p.s < 0 || p.s > p.road.length); hops++) if (!this.pass(p)) break;
        }
      } else if (p.state === "wait") {
        p.v = 0;
        p.timer += dt;
        p.look -= dt;
        if (p.look <= 0) {
          p.look = LOOK_EVERY_S;
          if (this.roadClear(p.road, p.s)) {
            p.state = "cross";
            p.crossFrom = pavementOffset(p.road, p.side);
            p.crossTo = -p.crossFrom;
            p.crossT = 0;
            this.addZone(p);
          } else if (p.timer > WAIT_MAX_S) {
            // No gap: walk on along the pavement.
            p.state = "walk";
            p.crossAt = undefined;
          }
        }
      } else {
        p.v = CROSS_SPEED;
        p.walked += CROSS_SPEED * dt;
        p.crossT += (CROSS_SPEED * dt) / Math.max(1, Math.abs(p.crossTo - p.crossFrom));
        p.off = p.crossFrom + (p.crossTo - p.crossFrom) * Math.min(1, p.crossT);
        if (p.crossT >= 1) {
          this.removeZone(p);
          p.state = "walk";
          p.side = (p.side * -1) as 1 | -1;
          p.crossAt = undefined;
          p.off = p.crossTo;
        }
      }
      if (p.state === "walk") {
        const want = pavementOffset(p.road, p.side);
        const d = want - p.off;
        const max = OFFSET_PER_S * dt;
        p.off += Math.abs(d) <= max ? d : Math.sign(d) * max;
      }
    }
  }
}
