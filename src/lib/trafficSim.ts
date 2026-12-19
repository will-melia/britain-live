// Simulated cars driving on the left along the road network. No junction rules yet: at a road's end a car
// carries straight on, or takes the nearest turn, and never waits. Pure code, so it can be tested.

import { emptyNetwork, latOf, lonOf, refsAt, type Network, type Road } from "./trafficNetwork.ts";

export const MAX_CARS = 700;
export const CAR_LENGTH_M = 4.3;

const MIN_GAP_M = 2; // bumper to bumper at a standstill
const HEADWAY_S = 1; // seconds of road kept to the car in front
const ACCEL = 2.5; // m/s per second
const BRAKE = 6;
const LANE_SPEED = 2.5; // m/s sideways when changing lane
const GROW_S = 0.3; // a new car fades up to size over this long
const SNAP_M = 3; // a car whose road vanished from the map data moves to one this close
const SETTLE_PER_S = 4; // how fast a sideways jump (a turn at a junction) fades out
const TURN_PER_S = 10; // how fast the car swings round to face a new heading

export type Car = {
  id: number;
  road: Road;
  s: number; // metres from the start of the road to the middle of the car
  dir: 1 | -1; // 1 = towards the end of the road
  v: number;
  speedFactor: number; // some drivers are faster than others
  lane: 1 | -1; // on a wide one-way road: left or right lane
  offset: number; // metres left of the road line, relative to its direction of travel
  len: number;
  colour: number;
  age: number;
  h?: number; // ground height under it, cached by the layer
  jx: number; // a jump still to be smoothed away, in metres east and south
  jy: number;
  hx?: number; // the heading it is drawn with, which follows the road heading smoothly
  hy?: number;
};

export type Rng = () => number;
export type Region = { x: number; y: number; radiusM: number };

export type Pose = { x: number; y: number; fx: number; fy: number; scale: number };

// Where along the road, as Mercator x and y.
export function pointAt(road: Road, s: number, out: [number, number]) {
  const { cum, xs, ys } = road;
  const n = cum.length;
  if (s <= 0) {
    out[0] = xs[0];
    out[1] = ys[0];
    return out;
  }
  if (s >= cum[n - 1]) {
    out[0] = xs[n - 1];
    out[1] = ys[n - 1];
    return out;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1);
  out[0] = xs[lo] + (xs[hi] - xs[lo]) * t;
  out[1] = ys[lo] + (ys[hi] - ys[lo]) * t;
  return out;
}

const A: [number, number] = [0, 0];
const B: [number, number] = [0, 0];

// The car's place and the way it faces on the road, in Mercator space (x east, y south). The heading is taken
// over a few metres either side so it turns smoothly through corners. The car sits left of the line.
function rawPose(car: Car, out: Pose): Pose {
  const { road, dir } = car;
  pointAt(road, car.s - dir * 1.6, A);
  pointAt(road, car.s + dir * 1.6, B);
  let fx = B[0] - A[0];
  let fy = B[1] - A[1];
  const l = Math.hypot(fx, fy) || 1;
  fx /= l;
  fy /= l;
  pointAt(road, car.s, A);
  // Left of travel in x-east, y-south space.
  out.x = A[0] + fy * car.offset * road.perM;
  out.y = A[1] - fx * car.offset * road.perM;
  out.fx = fx;
  out.fy = fy;
  out.scale = Math.min(1, car.age / GROW_S);
  return out;
}

// What to draw: the road pose, with any jump from changing road faded out and the heading eased, so cars
// glide round corners instead of snapping. dt is the time since the last draw.
export function carPose(car: Car, out: Pose, dt = 0): Pose {
  rawPose(car, out);
  if (dt > 0 && car.hx !== undefined && car.hy !== undefined) {
    const a = 1 - Math.exp(-dt * TURN_PER_S);
    const hx = car.hx + (out.fx - car.hx) * a;
    const hy = car.hy + (out.fy - car.hy) * a;
    const l = Math.hypot(hx, hy);
    if (l > 0.2) {
      out.fx = hx / l;
      out.fy = hy / l;
    }
  }
  car.hx = out.fx;
  car.hy = out.fy;
  out.x += car.jx * car.road.perM;
  out.y += car.jy * car.road.perM;
  return out;
}

// Where the car sits across the road. Two-way roads: the left lane. Wide one-way roads: either lane. Narrow
// one-way roads: the middle.
export function laneOffset(road: Road, lane: 1 | -1): number {
  if (road.oneway === 0) return road.width / 4;
  return road.width >= 11 ? (lane * road.width) / 4 : 0;
}

type Option = { road: Road; i: number; dir: 1 | -1; w: number };

export class Traffic {
  cars: Car[] = [];
  net: Network = emptyNetwork();
  private nextId = 1;
  private rng: Rng;
  private byRoad = new Map<string, Car[]>();

  constructor(rng: Rng = Math.random) {
    this.rng = rng;
  }

  // Swap in a fresh network (the map was moved or more tiles arrived). Cars stay on roads that are still
  // there, then every road is topped up towards its share of the car budget.
  setNetwork(net: Network, region: Region) {
    this.net = net;
    const keep: Car[] = [];
    for (const car of this.cars) {
      const road = net.byId.get(car.road.id);
      if (road) {
        if (this.distanceM(road, car.s, region) > region.radiusM * 1.6) continue;
        car.road = road;
        car.s = Math.min(Math.max(car.s, 0), road.length);
        keep.push(car);
      } else if (this.snap(car, net)) {
        // The map now describes this stretch of road differently (a closer or wider tile): same road, new line.
        if (this.distanceM(car.road, car.s, region) <= region.radiusM * 1.6) keep.push(car);
      }
    }
    this.cars = keep;
    this.index();

    const target = (r: Road) => (r.density * (r.length / 1000) * (r.oneway === 0 ? 2 : 1));
    let total = 0;
    for (const r of net.roads) total += target(r);
    const scale = total > MAX_CARS ? MAX_CARS / total : 1;
    for (const road of net.roads) {
      if (this.cars.length >= MAX_CARS) break;
      const want = target(road) * scale;
      const have = this.byRoad.get(road.id)?.length ?? 0;
      let add = Math.floor(want) + (this.rng() < want - Math.floor(want) ? 1 : 0) - have;
      for (let tries = 0; add > 0 && tries < add * 4; tries++) {
        if (this.spawn(road)) add--;
        if (this.cars.length >= MAX_CARS) break;
      }
    }
  }

  // Runs a change that moves the car to another road line, and fades out the sideways jump it would cause.
  private shift(car: Car, change: () => boolean): boolean {
    const a = rawPose(car, { x: 0, y: 0, fx: 0, fy: 0, scale: 0 });
    const ax = a.x;
    const ay = a.y;
    const old = car.road.perM;
    if (!change()) return false;
    const b = rawPose(car, { x: 0, y: 0, fx: 0, fy: 0, scale: 0 });
    car.jx += (ax - b.x) / old;
    car.jy += (ay - b.y) / old;
    return true;
  }

  // Moves a car whose road line is gone to the nearest line it can follow the same way.
  private snap(car: Car, net: Network): boolean {
    return this.shift(car, () => {
      const old = car.road;
      const p = pointAt(old, car.s, [0, 0]);
      pointAt(old, car.s - car.dir * 1.6, A);
      pointAt(old, car.s + car.dir * 1.6, B);
      let hx = B[0] - A[0];
      let hy = B[1] - A[1];
      const hl = Math.hypot(hx, hy) || 1;
      hx /= hl;
      hy /= hl;
      const reach = SNAP_M * old.perM;
      let best: { r: Road; i: number; t: number; dir: 1 | -1 } | null = null;
      let bestD = reach;
      for (const r of net.roads) {
        const [x0, y0, x1, y1] = r.box;
        if (p[0] < x0 - reach || p[0] > x1 + reach || p[1] < y0 - reach || p[1] > y1 + reach) continue;
        for (let i = 0; i + 1 < r.xs.length; i++) {
          const dx = r.xs[i + 1] - r.xs[i];
          const dy = r.ys[i + 1] - r.ys[i];
          const l2 = dx * dx + dy * dy;
          if (!l2) continue;
          const t = Math.min(1, Math.max(0, ((p[0] - r.xs[i]) * dx + (p[1] - r.ys[i]) * dy) / l2));
          const d = Math.hypot(r.xs[i] + dx * t - p[0], r.ys[i] + dy * t - p[1]);
          if (d >= bestD) continue;
          const dot = (hx * dx + hy * dy) / Math.sqrt(l2);
          if (Math.abs(dot) < 0.6) continue; // a crossing road, not this one
          const dir = dot > 0 ? 1 : -1;
          if ((dir === 1 && r.oneway === -1) || (dir === -1 && r.oneway === 1)) continue;
          bestD = d;
          best = { r, i, t, dir };
        }
      }
      if (!best) return false;
      car.road = best.r;
      car.dir = best.dir;
      car.s = best.r.cum[best.i] + best.t * (best.r.cum[best.i + 1] - best.r.cum[best.i]);
      return true;
    });
  }

  private distanceM(road: Road, s: number, region: Region) {
    const p = pointAt(road, s, [0, 0]);
    return Math.hypot(p[0] - region.x, p[1] - region.y) / road.perM;
  }

  private index() {
    this.byRoad.clear();
    for (const car of this.cars) {
      const list = this.byRoad.get(car.road.id);
      if (list) list.push(car);
      else this.byRoad.set(car.road.id, [car]);
    }
  }

  private spawn(road: Road): Car | null {
    const dir: 1 | -1 = road.oneway === 0 ? (this.rng() < 0.5 ? 1 : -1) : road.oneway;
    const lane: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
    const s = this.rng() * road.length;
    const len = CAR_LENGTH_M * (0.9 + this.rng() * 0.25);
    // Not on top of another car in the same lane.
    for (const o of this.byRoad.get(road.id) ?? []) {
      if (o.dir === dir && (road.oneway === 0 || o.lane === lane) && Math.abs(o.s - s) < len + MIN_GAP_M + 3) return null;
    }
    const speedFactor = 0.85 + this.rng() * 0.3;
    const car: Car = {
      id: this.nextId++,
      road,
      s,
      dir,
      v: road.speed * speedFactor * 0.8,
      speedFactor,
      lane,
      offset: laneOffset(road, lane),
      len,
      colour: Math.floor(this.rng() * 8),
      age: GROW_S, // full size at once: cars never change size on screen
      jx: 0,
      jy: 0,
    };
    this.cars.push(car);
    const list = this.byRoad.get(road.id);
    if (list) list.push(car);
    else this.byRoad.set(road.id, [car]);
    return car;
  }

  step(dt: number) {
    // Cars in the same lane of the same road and direction, front first.
    const lanes = new Map<string, Car[]>();
    for (const car of this.cars) {
      const key = `${car.road.id}|${car.dir}|${car.road.oneway === 0 ? 0 : car.lane}`;
      const list = lanes.get(key);
      if (list) list.push(car);
      else lanes.set(key, [car]);
    }
    for (const list of lanes.values()) {
      list.sort((a, b) => (b.s - a.s) * a.dir);
      for (let i = 0; i < list.length; i++) {
        const car = list[i];
        let target = car.road.speed * car.speedFactor;
        if (i > 0) {
          const lead = list[i - 1];
          const gap = (lead.s - car.s) * car.dir - (lead.len + car.len) / 2;
          target = Math.min(target, Math.max(0, (gap - MIN_GAP_M) / HEADWAY_S));
        }
        car.v = car.v < target ? Math.min(target, car.v + ACCEL * dt) : Math.max(target, car.v - BRAKE * dt);
      }
    }

    const dead = new Set<Car>();
    for (const car of this.cars) {
      car.age += dt;
      car.s += car.dir * car.v * dt;
      for (let hops = 0; hops < 4 && (car.s < 0 || car.s > car.road.length); hops++) {
        if (!this.pass(car)) {
          dead.add(car);
          break;
        }
      }
      const settle = Math.exp(-dt * SETTLE_PER_S);
      car.jx *= settle;
      car.jy *= settle;
      const want = laneOffset(car.road, car.lane);
      const d = want - car.offset;
      const max = LANE_SPEED * dt;
      car.offset += Math.abs(d) <= max ? d : Math.sign(d) * max;
    }
    if (dead.size) {
      this.cars = this.cars.filter((c) => !dead.has(c));
      this.index();
    }
  }

  // The car ran off an end of its road. Moves it on to the road that carries on most nearly straight.
  // Returns false if the car should be removed.
  private pass(car: Car): boolean {
    const { road } = car;
    const atEnd = car.s > road.length;
    const over = atEnd ? car.s - road.length : -car.s;
    const end = atEnd ? road.cum.length - 1 : 0;
    // Heading as it leaves the road: from the next vertex in towards the end it ran off.
    const prev = atEnd ? end - 1 : 1;
    let hx = road.xs[end] - road.xs[prev];
    let hy = road.ys[end] - road.ys[prev];
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    const options: Option[] = [];
    let sum = 0;
    for (const ref of refsAt(this.net, road.xs[end], road.ys[end])) {
      if (ref.road === road && ref.i === end) continue;
      const r = ref.road;
      for (const dir of [1, -1] as const) {
        if (dir === 1 && (ref.i >= r.cum.length - 1 || r.oneway === -1)) continue;
        if (dir === -1 && (ref.i <= 0 || r.oneway === 1)) continue;
        const j = ref.i + dir;
        let ox = r.xs[j] - r.xs[ref.i];
        let oy = r.ys[j] - r.ys[ref.i];
        const ol = Math.hypot(ox, oy) || 1;
        ox /= ol;
        oy /= ol;
        const dot = hx * ox + hy * oy;
        if (dot < -0.7) continue; // no U-turns off the end
        const w = (dot + 1) ** 3 + 0.02;
        options.push({ road: r, i: ref.i, dir, w });
        sum += w;
      }
    }
    if (options.length) {
      let pick = this.rng() * sum;
      let chosen = options[options.length - 1];
      for (const o of options) {
        pick -= o.w;
        if (pick <= 0) {
          chosen = o;
          break;
        }
      }
      this.shift(car, () => {
        car.road = chosen.road;
        car.dir = chosen.dir;
        car.s = chosen.road.cum[chosen.i] + chosen.dir * over;
        return true;
      });
      if (chosen.road.oneway !== 0 && chosen.road.width >= 11 && this.rng() < 0.2) car.lane = (car.lane * -1) as 1 | -1;
      return true;
    }
    // Dead end: turn round on a two-way road, leave a one-way one.
    if (road.oneway === 0) {
      this.shift(car, () => {
        car.dir = (car.dir * -1) as 1 | -1;
        car.s = Math.min(Math.max(atEnd ? road.length - over : over, 0), road.length);
        return true;
      });
      return true;
    }
    return false;
  }
}

export const lonLatOf = (x: number, y: number): [number, number] => [lonOf(x), latOf(y)];
