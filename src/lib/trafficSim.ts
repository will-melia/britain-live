// Simulated cars driving on the left along the road network. Pure code, so it can be tested.
//
// Vehicles come in six kinds (see VEHICLES), each with its own size, speed and Intelligent Driver Model
// settings, and a spawn mix that depends on the road class. Everything below uses each vehicle's real length.
//
// Each car picks the road it will take at the end of the one it is on as soon as it joins it, so it can see
// the queue on that road, slow for the corner, and turn smoothly onto it. Speed follows the Intelligent
// Driver Model: smooth starts and stops, and no car drives into the one in front. Junctions have simple
// priority rules and no signals or road signs: a car joining a road part way along it gives way, waiting at
// the line until the traffic on that road is GIVE_WAY_S seconds off (and taking a smaller gap after
// MAX_WAIT_S, so nothing locks up for good). Cars from different roads joining the same lane within CLAIM_M
// of the junction zip-merge: the one nearest the junction goes first and the rest fall in behind.

import { emptyNetwork, latOf, lonOf, refsAt, type Network, type Road } from "./trafficNetwork.ts";

export const MAX_CARS = 700;

export type VehicleKind = "hatchback" | "saloon" | "van" | "bus" | "lorry" | "motorbike";
export const VEHICLE_KINDS: readonly VehicleKind[] = ["hatchback", "saloon", "van", "bus", "lorry", "motorbike"];

// What makes each kind drive and look different. Lengths are the typical ones; each vehicle's own length is
// this times a random factor in lenVar. The Intelligent Driver Model settings: accel and decel are comfortable
// rates (m/s²), headway the seconds of road kept to the vehicle in front, minGap the bumper-to-bumper gap at a
// standstill (m), hardBrake the most it will ever brake at. speed is the range of driver speed factors.
export type VehicleSpec = {
  length: number; // m
  width: number; // m
  height: number; // m, roof of the body, for drawing
  lenVar: [number, number];
  speed: [number, number];
  accel: number;
  decel: number;
  hardBrake: number;
  headway: number;
  minGap: number;
};
export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  hatchback: { length: 4.3, width: 1.8, height: 1.4, lenVar: [0.9, 1.15], speed: [0.85, 1.15], accel: 1.6, decel: 2.5, hardBrake: 9, headway: 1.2, minGap: 2 },
  saloon: { length: 4.7, width: 1.85, height: 1.45, lenVar: [0.95, 1.1], speed: [0.88, 1.15], accel: 1.7, decel: 2.5, hardBrake: 9, headway: 1.2, minGap: 2 },
  van: { length: 5.4, width: 2, height: 2.1, lenVar: [0.95, 1.1], speed: [0.85, 1.05], accel: 1.3, decel: 2.4, hardBrake: 8, headway: 1.4, minGap: 2.2 },
  bus: { length: 10.6, width: 2.5, height: 4.3, lenVar: [0.97, 1.05], speed: [0.8, 0.95], accel: 1, decel: 2, hardBrake: 6, headway: 1.6, minGap: 2.5 },
  lorry: { length: 12, width: 2.5, height: 3.9, lenVar: [0.8, 1.15], speed: [0.8, 0.95], accel: 0.8, decel: 2, hardBrake: 6.5, headway: 1.8, minGap: 3 },
  motorbike: { length: 2.1, width: 0.8, height: 1.5, lenVar: [0.95, 1.05], speed: [0.95, 1.25], accel: 3, decel: 3.5, hardBrake: 9, headway: 1, minGap: 1.5 },
};
export const CAR_LENGTH_M = VEHICLES.hatchback.length;

// Relative weights of each kind on each road class, in VEHICLE_KINDS order: hatchback, saloon, van, bus, lorry,
// motorbike. Lorries and buses stay off the small roads (minor, service); vans are common on those; motorbikes
// are few everywhere. A road class not listed uses the minor row.
const MIX: Record<string, readonly number[]> = {
  motorway: [44, 22, 12, 2, 18, 2],
  trunk: [44, 21, 12, 4, 16, 3],
  primary: [46, 21, 13, 6, 11, 3],
  secondary: [48, 20, 15, 8, 6, 3],
  tertiary: [51, 21, 17, 4, 3, 4],
  minor: [54, 22, 19, 0, 0, 5],
  service: [47, 15, 31, 0, 0, 7],
};

// The kind of vehicle to spawn on a road of this class. r is a random number in [0, 1).
export function pickKind(cls: string, r: number): VehicleKind {
  const w = MIX[cls] ?? MIX.minor;
  let total = 0;
  for (const x of w) total += x;
  let pick = r * total;
  for (let k = 0; k < w.length; k++) {
    if (w[k] <= 0) continue;
    pick -= w[k];
    if (pick < 0) return VEHICLE_KINDS[k];
  }
  return "hatchback";
}

// Brake lights. A vehicle's brakes are "on" once it slows harder than BRAKE_ON_MS2, and stay on until it is
// clearly easing off (below BRAKE_OFF_MS2), so lights do not flicker as the Intelligent Driver Model's
// acceleration wobbles around zero. A vehicle at a standstill keeps them on while it is held (queue, give way,
// dead end) and releases them as it starts to pull away.
export const BRAKE_ON_MS2 = 0.9; // m/s², braking harder than this lights them
export const BRAKE_OFF_MS2 = 0.25; // m/s², braking less than this (or speeding up) lets them go
const BRAKE_HOLD_V = 0.4; // m/s, below this the vehicle counts as stopped
const BRAKE_START_MS2 = 0.3; // m/s², a stopped vehicle accelerating at least this hard has let go of the brake
const BRAKE_RISE_PER_S = 14; // how fast the lit level rises: near instant
const BRAKE_FALL_PER_S = 5; // and fades, so a tap on the brake still shows

// Is the brake on, given whether it was and the acceleration just applied (m/s², negative = slowing) at speed v?
export function brakeOn(was: boolean, acc: number, v: number): boolean {
  if (v < BRAKE_HOLD_V) return acc < BRAKE_START_MS2;
  if (was) return acc < -BRAKE_OFF_MS2;
  return acc < -BRAKE_ON_MS2;
}

// The lit level of the brake lights, 0..1, easing towards on or off over dt seconds.
export function easeBrake(level: number, on: boolean, dt: number): number {
  if (on) return Math.min(1, level + BRAKE_RISE_PER_S * dt);
  return Math.max(0, level - BRAKE_FALL_PER_S * dt);
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// How lit the lamps are for a night level (0 = day, 1 = full night, from the map's clock): headlights come on at
// dusk (a little before it is really dark, as drivers do) and the tail lights glow dimly with them. Brake lights
// are separate (Car.brake) and add to the tail level, day or night.
export type LampLevels = { head: number; tail: number };
export function lampLevels(night: number, out: LampLevels = { head: 0, tail: 0 }): LampLevels {
  const on = smooth(0.12, 0.45, night);
  out.head = on;
  out.tail = on * 0.4;
  return out;
}

const LANE_SPEED = 1.5; // m/s sideways when changing lane
const SETTLE_PER_S = 3; // how fast a leftover sideways jump fades out
const TURN_PER_S = 7; // how fast the car swings round to face the way it is going
const UTURN_PER_S = 2.2; // slower for a U-turn, so it reads as a turn and not a flip
const LOOK_M = 2.5; // the heading is taken across this far either side of the car
const DEAD_END_STOP_M = 1; // a car at a dead end turns round this far from the end
const CLAIM_M = 30; // within this of a junction a car checks who else is joining the same lane
const GIVE_WAY_S = 2.5; // a car joining a road waits for traffic on it this many seconds off
const MAX_WAIT_S = 8; // then takes a smaller gap, so nothing locks up for good
export const LEAVE_S = 0.5; // a vehicle stuck at the end of a one-way road shrinks away over this long
const DEAD_END_WEIGHT = 0.01; // how much less likely a turn into a one-way road with no way out is

export type Next = { road: Road; i: number; dir: 1 | -1; lane: 1 | -1; dot: number };
type Prev = { road: Road; s: number; dir: 1 | -1; entry: number }; // entry: where it joined the current road

export type Car = {
  id: number;
  road: Road;
  s: number; // metres from the start of the road to the middle of the car
  dir: 1 | -1; // 1 = towards the end of the road
  v: number;
  speedFactor: number; // some drivers are faster than others
  lane: 1 | -1; // on a wide one-way road: left or right lane
  offset: number; // metres left of the road line, relative to its direction of travel
  kind: VehicleKind;
  len: number; // metres, bumper to bumper; this vehicle's own, around VEHICLES[kind].length
  colour: number; // 0..7, an index into the layer's palette for this kind
  next?: Next | null; // the road it takes at the end of this one; null = dead end; undefined = not chosen yet
  prev?: Prev; // the road it came off, for a smooth heading just after a junction
  h?: number; // ground height it is drawn at, kept by the layer: eased towards groundH
  groundH?: number; // ground height under it at the layer's last lookup
  jx: number; // a jump still to be smoothed away, in metres east and south
  jy: number;
  hx?: number; // the heading it is drawn with, which follows the road heading smoothly
  hy?: number;
  uturn: number; // seconds left of a slow U-turn swing
  wait: number; // seconds spent giving way at this junction
  key: number; // which lane of which road, for queueing
  prog: number; // how far along that lane: s * dir
  braking: boolean; // the brake is on (with a little hysteresis, see brakeOn)
  brake: number; // brake light level 0..1, eased so it fades and does not pop
  leaving?: number; // seconds left before it is removed (stuck at the end of a one-way road), shrinking away
};

export type Rng = () => number;
export type Region = { x: number; y: number; radiusM: number };
export type Pose = { x: number; y: number; fx: number; fy: number; scale: number };
// May a new car appear here? The layer says no for points on screen once the view is filled.
export type SpawnCheck = (x: number, y: number) => boolean;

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

// The point d metres ahead of the car along the way it will drive (behind, if d < 0): onto the next road
// past the end of this one, and back along the road it came from before the start.
function along(car: Car, d: number, out: [number, number]) {
  const { road, dir } = car;
  const t = car.s + dir * d;
  if (d > 0 && (t > road.length || t < 0) && car.next) {
    const beyond = t > road.length ? t - road.length : -t;
    return pointAt(car.next.road, car.next.road.cum[car.next.i] + car.next.dir * beyond, out);
  }
  // Behind: back past the point where it joined this road (which may be part way along it), onto the old one.
  if (d < 0 && car.prev) {
    const since = (car.s - car.prev.entry) * dir;
    if (since < -d) return pointAt(car.prev.road, car.prev.s - car.prev.dir * (-d - Math.max(0, since)), out);
  }
  return pointAt(road, t, out);
}

const A: [number, number] = [0, 0];
const B: [number, number] = [0, 0];

// The car's place and the way it faces, in Mercator space (x east, y south). The heading is taken over a few
// metres either side, across junctions too, so it turns smoothly through corners. The car sits left of the line.
function rawPose(car: Car, out: Pose): Pose {
  along(car, -LOOK_M, A);
  along(car, LOOK_M, B);
  let fx = B[0] - A[0];
  let fy = B[1] - A[1];
  const l = Math.hypot(fx, fy);
  if (l > 0) {
    fx /= l;
    fy /= l;
  } else {
    fx = car.hx ?? 1;
    fy = car.hy ?? 0;
  }
  pointAt(car.road, car.s, A);
  out.x = A[0];
  out.y = A[1];
  out.fx = fx;
  out.fy = fy;
  out.scale = 1;
  return out;
}

// Moves a pose on the road line across to the car's lane: left of the way it faces, in x-east, y-south space.
function toLane(car: Car, out: Pose): Pose {
  const perM = car.road.perM;
  out.x += out.fy * car.offset * perM;
  out.y -= out.fx * car.offset * perM;
  return out;
}

// Where the car is drawn, before leftover jumps: in its lane, across from the heading it is drawn with.
function lanePose(car: Car, out: Pose) {
  rawPose(car, out);
  if (car.hx !== undefined && car.hy !== undefined) {
    out.fx = car.hx;
    out.fy = car.hy;
  }
  return toLane(car, out);
}

// What to draw: the road pose with any leftover jump faded out and the heading eased round, so cars glide
// round corners instead of snapping. dt is the time since the last draw.
export function carPose(car: Car, out: Pose, dt = 0): Pose {
  rawPose(car, out);
  if (car.hx !== undefined && car.hy !== undefined && dt <= 0) {
    out.fx = car.hx;
    out.fy = car.hy;
  } else if (car.hx !== undefined && car.hy !== undefined) {
    const want = Math.atan2(out.fy, out.fx);
    const have = Math.atan2(car.hy, car.hx);
    let diff = want - have;
    while (diff > Math.PI) diff -= 2 * Math.PI;
    while (diff < -Math.PI) diff += 2 * Math.PI;
    // A full reversal swings clockwise on the map (a right turn, from the left lane).
    if (Math.abs(diff) > Math.PI - 0.05) diff = Math.abs(diff);
    const rate = car.uturn > 0 ? UTURN_PER_S : TURN_PER_S;
    const a = have + diff * (1 - Math.exp(-dt * rate));
    out.fx = Math.cos(a);
    out.fy = Math.sin(a);
  }
  car.hx = out.fx;
  car.hy = out.fy;
  toLane(car, out);
  out.x += car.jx * car.road.perM;
  out.y += car.jy * car.road.perM;
  out.scale = car.leaving === undefined ? 1 : Math.max(0, car.leaving / LEAVE_S);
  return out;
}

// Where a vehicle of this width sits across the road. Two-way roads: the middle of the left lane, but a wide
// vehicle on a narrow road moves over as far as it must to keep clear of the centre line (and a bus does not
// clip the kerb). Wide one-way roads: either lane. Narrow one-way roads: the middle.
export function laneOffset(road: Road, lane: 1 | -1, width = 0): number {
  if (road.oneway === 0) {
    const centre = road.width / 4;
    const clear = width / 2 + 0.1; // its inner side stays this clear of the centre line
    return Math.max(clear, Math.min(centre, road.width / 2 - width / 2));
  }
  return road.width >= 11 ? (lane * road.width) / 4 : 0;
}

// Which queue a car on this road, going this way, in this lane, is in.
const laneKey = (road: Road, dir: 1 | -1, lane: 1 | -1) =>
  road.n * 4 + (dir === 1 ? 0 : 2) + (road.oneway !== 0 && road.width >= 11 && lane === -1 ? 1 : 0);

// Fastest a car may go this far before a corner, braking comfortably, to take it at a sensible speed.
function cornerSpeed(dot: number, distM: number, decel: number): number {
  if (dot > 0.95) return Infinity;
  const corner = 4 + 10 * Math.max(0, dot) ** 2; // about 4 m/s for a right angle
  return Math.sqrt(corner * corner + 2 * decel * Math.max(0, distM));
}

export class Traffic {
  cars: Car[] = [];
  net: Network = emptyNetwork();
  private nextId = 1;
  private rng: Rng;
  private runs = new Map<number, number>(); // lane key -> index of its first (front) car in this.cars
  private claims = new Map<number, { car: Car; remaining: number }>(); // junction entry -> car nearest it
  private filled = false; // the view has had its first full set of cars
  private noWayOut = new Map<number, boolean>(); // road n * 2 + direction -> a one-way road that leads nowhere

  constructor(rng: Rng = Math.random) {
    this.rng = rng;
  }

  // Swap in a network (the view moved onto other tiles, or a tile arrived). Roads of tiles still in it are the
  // same objects, so cars on them carry on untouched; cars on tiles that left are dropped (they are far off).
  setNetwork(net: Network, region?: Region, canSpawn?: SpawnCheck) {
    this.net = net;
    this.noWayOut.clear();
    const has = (r: Road) => net.byId.get(r.id) === r;
    this.cars = this.cars.filter((car) => {
      if (!has(car.road)) return false;
      if (car.next && !has(car.next.road)) car.next = undefined;
      if (car.next === null) car.next = undefined; // a tile may have arrived beyond the dead end
      if (car.prev && !has(car.prev.road)) car.prev = undefined;
      return true;
    });
    if (region) this.maintain(region, canSpawn);
  }

  // Drops cars that have drifted far from the view and tops the rest up towards the density the roads near
  // the view call for. After the first fill, new cars only appear where canSpawn allows (off screen).
  maintain(region: Region, canSpawn?: SpawnCheck) {
    const far = region.radiusM * 1.6;
    this.cars = this.cars.filter((c) => this.distanceM(c.road, c.s, region) <= far);

    const roads: Road[] = [];
    const weights: number[] = [];
    let total = 0;
    for (const r of this.net.roads) {
      const [x0, y0, x1, y1] = r.box;
      const dx = Math.max(x0 - region.x, 0, region.x - x1);
      const dy = Math.max(y0 - region.y, 0, region.y - y1);
      if (Math.hypot(dx, dy) / r.perM > region.radiusM) continue;
      const w = r.density * (r.length / 1000) * (r.oneway === 0 ? 2 : 1);
      roads.push(r);
      total += w;
      weights.push(total);
    }
    const target = Math.min(MAX_CARS, Math.round(total));
    if (this.cars.length < target * 0.5) this.filled = false; // a jump to somewhere new: fill it all
    const check = this.filled ? canSpawn : undefined;
    let want = target - this.cars.length;
    for (let tries = 0; want > 0 && tries < want * 4 + 20; tries++) {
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
    if (target > 0 && this.cars.length >= target * 0.9) this.filled = true;
    this.sort();
  }

  private distanceM(road: Road, s: number, region: Region) {
    const p = pointAt(road, s, [0, 0]);
    return Math.hypot(p[0] - region.x, p[1] - region.y) / road.perM;
  }

  private spawn(road: Road, canSpawn?: SpawnCheck): Car | null {
    const dir: 1 | -1 = road.oneway === 0 ? (this.rng() < 0.5 ? 1 : -1) : road.oneway;
    const lane: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
    const s = this.rng() * road.length;
    const kind = pickKind(road.cls, this.rng());
    const spec = VEHICLES[kind];
    const len = spec.length * (spec.lenVar[0] + this.rng() * (spec.lenVar[1] - spec.lenVar[0]));
    if (canSpawn) {
      const p = pointAt(road, s, [0, 0]);
      if (!canSpawn(p[0], p[1])) return null;
    }
    // Not on top of another car in the same lane.
    const key = laneKey(road, dir, lane);
    for (const o of this.cars) {
      if (o.key === key && Math.abs(o.s - s) < (len + o.len) / 2 + spec.minGap + 4) return null;
    }
    const speedFactor = spec.speed[0] + this.rng() * (spec.speed[1] - spec.speed[0]);
    const car: Car = {
      id: this.nextId++,
      road,
      s,
      dir,
      v: road.speed * speedFactor * 0.6,
      speedFactor,
      lane,
      offset: laneOffset(road, lane, spec.width),
      kind,
      len,
      colour: Math.floor(this.rng() * 8),
      jx: 0,
      jy: 0,
      uturn: 0,
      wait: 0,
      key,
      prog: s * dir,
      braking: false,
      brake: 0,
    };
    this.cars.push(car);
    return car;
  }

  // Cars in lane order, front first within each lane. Insertion sort: from one frame to the next the order
  // hardly changes, so this is close to one pass.
  private sort() {
    const cars = this.cars;
    for (const c of cars) {
      c.key = laneKey(c.road, c.dir, c.lane);
      c.prog = c.s * c.dir;
    }
    for (let i = 1; i < cars.length; i++) {
      const c = cars[i];
      let j = i - 1;
      while (j >= 0 && (cars[j].key > c.key || (cars[j].key === c.key && cars[j].prog < c.prog))) {
        cars[j + 1] = cars[j];
        j--;
      }
      cars[j + 1] = c;
    }
    this.runs.clear();
    for (let i = 0; i < cars.length; i++) if (!i || cars[i - 1].key !== cars[i].key) this.runs.set(cars[i].key, i);
  }

  // The roads a car can take off the end of this road it is heading for, and how straight on each one is
  // (dot: 1 = straight on, 0 = a right angle). No U-turns.
  private exits(road: Road, dir: 1 | -1): { road: Road; i: number; dir: 1 | -1; dot: number }[] {
    const end = dir === 1 ? road.cum.length - 1 : 0;
    const prev = end - dir;
    let hx = road.xs[end] - road.xs[prev];
    let hy = road.ys[end] - road.ys[prev];
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    const out: { road: Road; i: number; dir: 1 | -1; dot: number }[] = [];
    for (const ref of refsAt(this.net, road.xs[end], road.ys[end])) {
      const r = ref.road;
      if (r === road && ref.i === end) continue;
      for (const d of [1, -1] as const) {
        if (d === 1 && (ref.i >= r.cum.length - 1 || r.oneway === -1)) continue;
        if (d === -1 && (ref.i <= 0 || r.oneway === 1)) continue;
        if (r === road && d !== dir) continue; // straight back the way it came
        const j = ref.i + d;
        let ox = r.xs[j] - r.xs[ref.i];
        let oy = r.ys[j] - r.ys[ref.i];
        const ol = Math.hypot(ox, oy) || 1;
        ox /= ol;
        oy /= ol;
        const dot = hx * ox + hy * oy;
        if (dot < -0.7) continue; // no U-turns at junctions
        out.push({ road: r, i: ref.i, dir: d, dot });
      }
    }
    return out;
  }

  // A one-way road that, driven this way, ends with no road on: a vehicle there can only pull up and leave.
  private leadsNowhere(road: Road, dir: 1 | -1): boolean {
    if (road.oneway === 0) return false;
    const k = road.n * 2 + (dir === 1 ? 0 : 1);
    let v = this.noWayOut.get(k);
    if (v === undefined) {
      v = this.exits(road, dir).length === 0;
      this.noWayOut.set(k, v);
    }
    return v;
  }

  // The road the car will take off the end it is heading for: most likely the one that carries on straightest,
  // and hardly ever a one-way road that leads nowhere.
  private choose(car: Car): Next | null {
    const options: Next[] = [];
    const weights: number[] = [];
    let sum = 0;
    for (const e of this.exits(car.road, car.dir)) {
      let lane = car.lane;
      if (e.road.oneway !== 0 && e.road.width >= 11 && this.rng() < 0.2) lane = (lane * -1) as 1 | -1;
      options.push({ road: e.road, i: e.i, dir: e.dir, lane, dot: e.dot });
      const w = ((e.dot + 1) ** 3 + 0.02) * (this.leadsNowhere(e.road, e.dir) ? DEAD_END_WEIGHT : 1);
      sum += w;
      weights.push(sum);
    }
    if (!options.length) return null;
    const pick = this.rng() * sum;
    for (let k = 0; k < options.length; k++) if (pick <= weights[k]) return options[k];
    return options[options.length - 1];
  }

  // The rearmost car in that lane of that road that is still ahead of a point on it.
  private rearmostAhead(key: number, prog: number, not: Car): Car | null {
    const start = this.runs.get(key);
    if (start === undefined) return null;
    let found: Car | null = null;
    for (let i = start; i < this.cars.length && this.cars[i].key === key; i++) {
      const c = this.cars[i];
      if (c.prog <= prog) break;
      if (c !== not) found = c;
    }
    return found;
  }

  // The frontmost car in that lane that has not yet reached a point on it.
  private frontmostBehind(key: number, prog: number, not: Car): Car | null {
    const start = this.runs.get(key);
    if (start === undefined) return null;
    for (let i = start; i < this.cars.length && this.cars[i].key === key; i++) {
      const c = this.cars[i];
      if (c.prog <= prog && c !== not) return c;
    }
    return null;
  }

  // Is there room in that lane at s, and nothing about to arrive there?
  private clearAt(road: Road, dir: 1 | -1, lane: 1 | -1, s: number, car: Car): boolean {
    const key = laneKey(road, dir, lane);
    const start = this.runs.get(key);
    if (start === undefined) return true;
    for (let i = start; i < this.cars.length && this.cars[i].key === key; i++) {
      const c = this.cars[i];
      if (c === car) continue;
      const ahead = (c.s - s) * dir; // how far c is in front of s, the way that lane runs
      if (ahead > -((c.len + car.len) / 2 + 3) && ahead < (c.len + car.len) / 2 + 3) return false;
      if (ahead < 0 && -ahead < c.v * GIVE_WAY_S + 6) return false;
    }
    return true;
  }

  private static entryKey(n: Next) {
    return laneKey(n.road, n.dir, n.lane) * 65536 + n.i;
  }

  // At each junction entry, the car nearest to it goes first; others joining the same lane fall in behind.
  private claimEntries() {
    this.claims.clear();
    for (const car of this.cars) {
      const n = car.next;
      if (!n) continue;
      const remaining = car.dir === 1 ? car.road.length - car.s : car.s;
      if (remaining > CLAIM_M) continue;
      const k = Traffic.entryKey(n);
      const held = this.claims.get(k);
      if (!held || remaining < held.remaining || (remaining === held.remaining && car.id < held.car.id))
        this.claims.set(k, { car, remaining });
    }
  }

  // Who the car must keep behind as it joins the next road, as a gap and that car's speed: the car nearer
  // the same entry (a zip merge), and, when joining part way along a road, a stop at the line while traffic
  // on it is about to pass.
  private junctionLeader(car: Car, remaining: number): { gap: number; v: number } | null {
    const n = car.next;
    if (!n || remaining > CLAIM_M) return null;
    const spec = VEHICLES[car.kind];
    let gap = Infinity;
    let v = 0;
    const held = this.claims.get(Traffic.entryKey(n));
    if (held && held.car !== car) {
      gap = remaining - held.remaining - (car.len + held.car.len) / 2;
      v = held.car.v;
    }
    // Traffic already on that road, coming up to where this car joins it.
    const committed = remaining - car.len / 2 < (car.v * car.v) / (2 * spec.decel) + 0.3;
    if (!committed) {
      const entry = n.road.cum[n.i] * n.dir;
      const c = this.frontmostBehind(laneKey(n.road, n.dir, n.lane), entry, car);
      const giveWayS = car.wait > MAX_WAIT_S ? 0.8 : GIVE_WAY_S; // after a long wait, take a smaller gap
      if (c && entry - c.prog - c.len / 2 < c.v * giveWayS + 4) {
        const line = remaining - car.len / 2 + spec.minGap - 0.5;
        if (line < gap) {
          gap = line;
          v = 0;
        }
      }
    }
    return gap === Infinity ? null : { gap, v };
  }

  step(dt: number) {
    if (dt <= 0) return;
    this.sort();
    this.claimEntries();
    const cars = this.cars;
    let dead: Set<Car> | null = null;

    // Speeds, from the positions at the start of the step.
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const spec = VEHICLES[car.kind];
      if (car.next === undefined) car.next = this.choose(car);
      const remaining = car.dir === 1 ? car.road.length - car.s : car.s;
      let v0 = car.road.speed * car.speedFactor;
      let gap = Infinity;
      let leadV = 0;
      const ahead = i > 0 && cars[i - 1].key === car.key ? cars[i - 1] : null;
      if (ahead) {
        gap = ahead.prog - car.prog - (ahead.len + car.len) / 2;
        leadV = ahead.v;
      } else if (car.next) {
        const n = car.next;
        const entry = n.road.cum[n.i] * n.dir;
        const lead = this.rearmostAhead(laneKey(n.road, n.dir, n.lane), entry, car);
        if (lead) {
          gap = remaining + (lead.prog - entry) - (lead.len + car.len) / 2;
          leadV = lead.v;
        }
        v0 = Math.min(v0, cornerSpeed(n.dot, remaining - car.len / 2, spec.decel));
        const j = this.junctionLeader(car, remaining);
        if (j && j.gap < gap) {
          gap = j.gap;
          leadV = j.v;
        }
        if (j && car.v < 0.5) car.wait += dt;
      } else {
        // Dead end: pull up at the end, as if behind a parked car there.
        gap = remaining - car.len / 2 + spec.minGap - DEAD_END_STOP_M;
      }
      const sStar = spec.minGap + Math.max(0, car.v * spec.headway + (car.v * (car.v - leadV)) / (2 * Math.sqrt(spec.accel * spec.decel)));
      const free = 1 - (car.v / Math.max(v0, 0.1)) ** 4;
      const acc = gap === Infinity ? spec.accel * free : spec.accel * (free - (sStar / Math.max(gap, 0.1)) ** 2);
      const v0Speed = car.v;
      car.v = Math.max(0, car.v + Math.max(-spec.hardBrake, Math.min(spec.accel, acc)) * dt);
      // Never into the car in front, whatever the braking limit says.
      if (ahead) car.v = Math.min(car.v, Math.max(0, gap - 0.5) / dt + ahead.v);
      // The brake lights follow the acceleration that was really applied (after all the limits above).
      car.braking = brakeOn(car.braking, (car.v - v0Speed) / dt, car.v);
      car.brake = easeBrake(car.brake, car.braking, dt);
    }

    for (const car of cars) {
      car.s += car.dir * car.v * dt;
      for (let hops = 0; hops < 4 && (car.s < 0 || car.s > car.road.length); hops++) {
        if (!this.pass(car)) break;
        car.wait = 0;
      }
      // A dead end: turn round once stopped (two-way), or leave (one-way).
      if (car.leaving !== undefined) {
        car.leaving -= dt;
        if (car.leaving <= 0) (dead ??= new Set()).add(car);
      } else if (car.next === null) {
        const remaining = car.dir === 1 ? car.road.length - car.s : car.s;
        if (remaining <= car.len / 2 + DEAD_END_STOP_M + 0.5 && car.v < 0.5) {
          if (car.road.oneway !== 0) car.leaving = LEAVE_S; // shrinks away, so it does not just vanish
          else if (this.clearAt(car.road, (car.dir * -1) as 1 | -1, car.lane, car.s, car)) this.turnRound(car);
        }
      }
      car.uturn = Math.max(0, car.uturn - dt);
      const settle = Math.exp(-dt * SETTLE_PER_S);
      car.jx *= settle;
      car.jy *= settle;
      const want = laneOffset(car.road, car.lane, VEHICLES[car.kind].width);
      const d = want - car.offset;
      const max = LANE_SPEED * dt;
      car.offset += Math.abs(d) <= max ? d : Math.sign(d) * max;
    }
    if (dead) {
      const gone = dead;
      this.cars = this.cars.filter((c) => !gone.has(c));
    }
  }

  // Runs a change that moves the car to another road line, and fades out any jump it would cause. The drawn
  // heading does not change at that moment, so on a U-turn the car swings across as it turns, not before.
  private shift(car: Car, change: () => void) {
    const a = lanePose(car, { x: 0, y: 0, fx: 0, fy: 0, scale: 0 });
    const ax = a.x;
    const ay = a.y;
    const old = car.road.perM;
    change();
    const b = lanePose(car, { x: 0, y: 0, fx: 0, fy: 0, scale: 0 });
    car.jx += (ax - b.x) / old;
    car.jy += (ay - b.y) / old;
  }

  // The car ran off the end of its road: on to the road it chose. Returns false if there is none (it stays
  // at the end and turns round or leaves next step).
  private pass(car: Car): boolean {
    if (car.next === undefined) car.next = this.choose(car);
    const { road } = car;
    const atEnd = car.s > road.length;
    const over = atEnd ? car.s - road.length : -car.s;
    const next = car.next;
    if (!next) {
      car.s = atEnd ? road.length : 0;
      return false;
    }
    this.shift(car, () => {
      car.prev = { road, s: atEnd ? road.length : 0, dir: car.dir, entry: next.road.cum[next.i] };
      car.road = next.road;
      car.dir = next.dir;
      car.lane = next.lane;
      car.s = next.road.cum[next.i] + next.dir * over;
      car.next = this.choose(car);
    });
    return true;
  }

  private turnRound(car: Car) {
    this.shift(car, () => {
      car.dir = (car.dir * -1) as 1 | -1;
      car.prev = undefined;
      car.next = this.choose(car);
    });
    car.uturn = 1.2;
    car.v = 0;
  }
}

export const lonLatOf = (x: number, y: number): [number, number] => [lonOf(x), latOf(y)];
