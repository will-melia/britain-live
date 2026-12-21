// Simulated cars driving on the left along the road network. Pure code, so it can be tested.
//
// Vehicles come in six kinds (see VEHICLES), each with its own size, speed and Intelligent Driver Model
// settings, and a spawn mix that depends on the road class. Everything below uses each vehicle's real length.
//
// Each car picks the road it will take at the end of the one it is on as soon as it joins it, so it can see
// the queue on that road, slow for the corner, and turn smoothly onto it. Speed follows the Intelligent
// Driver Model: smooth starts and stops, and no car drives into the one in front. Junctions follow these rules:
// - A car joining a road part way along it gives way, waiting at the line until the traffic on that road is
//   GIVE_WAY_S seconds off (and taking a smaller gap after MAX_WAIT_S, so nothing locks up for good). Cars from
//   different roads joining the same lane within CLAIM_M of the junction zip-merge: the one nearest the
//   junction goes first and the rest fall in behind.
// - Vehicles whose paths cross at a junction take turns through its box (see BOX_MIN_R), so none drive through
//   another. This is the basic rule everywhere; the two below only hold cars back before it.
// - Traffic lights (trafficJunctions.ts decides which junctions have them, from the road classes): a car stops
//   at the stop line on red or amber unless it is too close to stop comfortably, and goes on green. Red and
//   amber follow a fixed cycle read off a shared clock (Traffic.setClock), the same for every visitor and
//   whatever the frame rate. A car that has stood a long time at a red goes anyway, so nothing locks up.
// - Signs: where a minor road meets a better one, its cars give way (or stop first, at a STOP sign) and enter
//   the box only when no conflicting main road car is within a few seconds of it, until they have waited
//   MAX_WAIT_S; main road cars never wait for them. Junctions of roads of one class have no sign.

import { emptyNetwork, latOf, lonOf, nodeKey, refsAt, type Network, type Road } from "./trafficNetwork.ts";
import { DUTY_STOP, DUTY_YIELD, JunctionControl, type Junction, type SignState } from "./trafficJunctions.ts";
import { desiredSpeedMs } from "./speedLimits.ts";
import { beside, gapToPassers, PASS_SPEED, planPass, STAND_BACK_M, stepPass, type Around } from "./busPass.ts";
import { routeHere, routeKind, routesFor, routeTurn, type RouteIndex } from "./busRouteMatch.ts";
import { adjustKind, endDwell, JUNCTION_CLEAR_M, newBus, planStop, roadWeight, startDwell, updatePull, type BusState } from "./busService.ts";
import {
  EXTRA_KINDS,
  EXTRA_VEHICLES,
  extraShare,
  isEmergency,
  MAX_EMERGENCY,
  pickExtra,
  type CrossingSource,
  type ExtraKind,
} from "./trafficRoadUsers.ts";

export const MAX_CARS = 700;

// The cars, vans and the like, then the extra road users (cyclists and emergency vehicles, see trafficRoadUsers.ts).
export type VehicleKind = "hatchback" | "saloon" | "van" | "bus" | "lorry" | "motorbike" | ExtraKind;
export const VEHICLE_KINDS: readonly VehicleKind[] = ["hatchback", "saloon", "van", "bus", "lorry", "motorbike", ...EXTRA_KINDS];

// What makes each kind drive and look different. Lengths are the typical ones; each vehicle's own length is
// this times a random factor in lenVar. The Intelligent Driver Model settings: accel and decel are comfortable
// rates (m/s²), headway the seconds of road kept to the vehicle in front, minGap the bumper-to-bumper gap at a
// standstill (m), hardBrake the most it will ever brake at. speed is the range of driver speed factors: the share
// of the road's speed (speedLimits.ts) a driver goes at. Each kind also has caps of its own there (lorries 56 mph).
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
  vmax?: number; // m/s, the road speed it will not go above (cyclists)
};
export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  hatchback: { length: 4.3, width: 1.8, height: 1.4, lenVar: [0.9, 1.15], speed: [0.82, 1.07], accel: 1.6, decel: 2.5, hardBrake: 9, headway: 1.2, minGap: 2 },
  saloon: { length: 4.7, width: 1.85, height: 1.45, lenVar: [0.95, 1.1], speed: [0.85, 1.08], accel: 1.7, decel: 2.5, hardBrake: 9, headway: 1.2, minGap: 2 },
  van: { length: 5.4, width: 2, height: 2.1, lenVar: [0.95, 1.1], speed: [0.8, 1.02], accel: 1.3, decel: 2.4, hardBrake: 8, headway: 1.4, minGap: 2.2 },
  bus: { length: 10.6, width: 2.5, height: 4.3, lenVar: [0.97, 1.05], speed: [0.8, 0.97], accel: 1, decel: 2, hardBrake: 6, headway: 1.6, minGap: 2.5 },
  lorry: { length: 12, width: 2.5, height: 3.9, lenVar: [0.8, 1.15], speed: [0.9, 1], accel: 0.8, decel: 2, hardBrake: 6.5, headway: 1.8, minGap: 3 },
  motorbike: { length: 2.1, width: 0.8, height: 1.5, lenVar: [0.95, 1.05], speed: [0.9, 1.12], accel: 3, decel: 3.5, hardBrake: 9, headway: 1, minGap: 1.5 },
  ...EXTRA_VEHICLES,
};
// The speed a vehicle of this kind is happy to drive on this road, before its driver's own speed factor.
export const roadSpeed = (road: Road, kind: VehicleKind) => Math.min(desiredSpeedMs(kind, road), VEHICLES[kind].vmax ?? Infinity);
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

// The kind of vehicle to spawn on a road of this class. r is a random number in [0, 1). A small share are the
// extra kinds (cyclists, emergency vehicles), none of them on the roads that rule them out.
export function pickKind(cls: string, r: number): VehicleKind {
  const extra = extraShare(cls);
  if (r < extra) return pickExtra(cls, r / extra) ?? "hatchback";
  r = (r - extra) / (1 - extra);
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
const SAME_SPOT_M = 1; // vertices of one road closer than this along it are the same place
const SEE_AHEAD_M = 30; // how far a car looks for the one in front along short pieces beyond its next road
const CLAIM_M = 30; // within this of a junction a car checks who else is joining the same lane
const GIVE_WAY_S = 2.5; // a car joining a road waits for traffic on it this many seconds off
const MAX_WAIT_S = 8; // then takes a smaller gap, so nothing locks up for good
const TURN_PATIENCE_S = 20; // a car that cannot turn round at a dead end for this long leaves instead
// The last resort against gridlock. The junction rules are first come, first served, and on the short pieces a
// town's roads are cut into, queues can end up waiting on one another in a ring that no rule unwinds. A vehicle
// that has not got STUCK_MOVE_M further in STUCK_S leaves (shrinking away): the one at the front of its lane
// first, any other half as long again after. STUCK_S is longer than the longest light cycle (89 s).
export const STUCK_S = 120;
const STUCK_MOVE_M = 4;
// Junction boxes. Where three or more road arms meet, vehicles whose paths cross take turns: each one
// reserves the box once it is within comfortable braking distance of the line (BOX_MIN_R or half the widest
// road there, back from the middle), and gets it only if no vehicle holding it has a path that comes within
// their half-widths plus BOX_CLEAR_M of its own. Vehicles in the same lane follow each other through; opposite
// streams on a two-way road do not conflict, so they keep flowing; vehicles merging into one lane zip-merge
// (claimEntries) as before. A vehicle that has waited BOX_PATIENCE_S goes before newer arrivals that would
// cross it, and after BOX_FORCE_S it goes anyway, so nothing locks up.
const BOX_MIN_R = 3;
const BOX_CLEAR_M = 0.5;
const BOX_PATIENCE_S = 6;
const BOX_FORCE_S = 20;
const JAM_PATIENCE_S = 45; // then it moves up into a jammed road out after all
export const LEAVE_S = 0.5; // a vehicle stuck at the end of a one-way road shrinks away over this long
const DEAD_END_WEIGHT = 0.01; // how much less likely a turn into a one-way road with no way out is

// at: a bus on a route may leave its road part way, at that vertex of it, instead of at the end.
export type Next = { road: Road; i: number; dir: 1 | -1; lane: 1 | -1; dot: number; at?: number };

// A vehicle's way through one junction box: its path as two straight pieces A-M-B, in metres from the junction
// point (x east, y south), how wide it is, which lane it comes from, and where it is clear of the box again.
export type BoxPath = {
  key: number; // the junction point
  inKey: number; // the lane it arrives in: vehicles from one lane never conflict, they queue
  outKey: number; // the lane it leaves in: vehicles merging into one lane zip-merge (claimEntries), not take turns here
  r: number; // the box's radius, metres
  ax: number;
  ay: number;
  mx: number;
  my: number;
  bx: number;
  by: number;
  w: number;
  next: Next | null; // the turn it is for (null: straight on along its own road)
  inRoad: Road;
  outRoad: Road;
  outProg: number; // the junction point along outRoad, as s * dir there
};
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
  lookedAt?: number; // and when that was (ms)
  jx: number; // a jump still to be smoothed away, in metres east and south
  jy: number;
  hx?: number; // the heading it is drawn with, which follows the road heading smoothly
  hy?: number;
  uturn: number; // seconds left of a slow U-turn swing
  wait: number; // seconds spent giving way at this junction
  held?: boolean; // stopped short of a junction last step: a light, a sign, or waiting for the box
  mark?: { road: Road; s: number }; // where it last got STUCK_MOVE_M further
  stood?: number; // seconds since then
  key: number; // which lane of which road, for queueing
  prog: number; // how far along that lane: s * dir
  braking: boolean; // the brake is on (with a little hysteresis, see brakeOn)
  brake: number; // brake light level 0..1, eased so it fades and does not pop
  leaving?: number; // seconds left before it is removed (stuck at the end of a one-way road), shrinking away
  inTheWay?: boolean; // standing nose to nose with a tram (trafficTrams.ts): it turns back, or leaves
  boxes?: BoxPath[]; // junction boxes it holds, until it is clear of each
  waiting?: BoxPath; // the box it is waiting for
  boxWait?: number; // seconds it has waited for it
  jamWait?: number; // seconds it has held back from a box because the road out was jammed
  sign?: SignState; // what it has decided about the signal or sign at the junction it is heading for
  bus?: BusState; // a bus's stops, route and wait (busService.ts)
  around?: Around; // going round a standing bus (busPass.ts)
};

// Where along its road a car leaves it, and how far off that is.
export const leaveS = (car: Car) => (car.next?.at !== undefined ? car.road.cum[car.next.at] : car.dir === 1 ? car.road.length : 0);
export const toLeave = (car: Car) => (leaveS(car) - car.s) * car.dir;
const widthOf = (car: Car) => VEHICLES[car.kind].width;
// At the end of a one-way fast road (where the loaded roads stop) a car drives off at speed: braking to a stop
// there, as at any other dead end, backed a motorway's traffic up into the view.
const runsOff = (car: Car) => car.next === null && car.road.oneway !== 0 && isFast(car.road);
const FEED_SPACING = 0.6; // how close, as a share of the average spacing, fed-in cars may be placed
// Which count a road's cars belong to (see maintain): 0 for streets, 1 for motorways and trunk roads, 2 for any
// road with a measured flow. On 1 and 2 what drives is soon gone.
const poolOf = (road: Road) => (road.timed ? 2 : road.cls === "motorway" || road.cls === "trunk" ? 1 : 0);
const isFast = (road: Road) => poolOf(road) > 0;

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
  const beyond = (t - leaveS(car)) * dir;
  if (d > 0 && beyond > 0 && car.next) {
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

// Where the car will be d metres on from its middle, in its lane, and the way it will be facing there.
export function pathPose(car: Car, d: number, out: Pose): Pose {
  along(car, d - 1, A);
  along(car, d + 1, B);
  const fx = B[0] - A[0];
  const fy = B[1] - A[1];
  const l = Math.hypot(fx, fy) || 1;
  along(car, d, A);
  out.x = A[0];
  out.y = A[1];
  out.fx = fx / l;
  out.fy = fy / l;
  out.scale = 1;
  return toLane(car, out);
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
  // A cyclist (narrower than any motor vehicle) keeps to the kerb side of the lane, about a metre from the edge.
  if (width > 0 && width < 0.7 && road.width >= 6) {
    if (road.oneway === 0) return road.width / 2 - 1;
    return road.width >= 11 ? (lane * road.width) / 2 - lane * 1 : 0;
  }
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

// The shortest distance between segments p1-p2 and q1-q2 (0 if they cross).
function segmentGap(p1x: number, p1y: number, p2x: number, p2y: number, q1x: number, q1y: number, q2x: number, q2y: number) {
  const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d1 = cross(q1x, q1y, q2x, q2y, p1x, p1y);
  const d2 = cross(q1x, q1y, q2x, q2y, p2x, p2y);
  const d3 = cross(p1x, p1y, p2x, p2y, q1x, q1y);
  const d4 = cross(p1x, p1y, p2x, p2y, q2x, q2y);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  const toSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    return Math.hypot(ax + dx * t - px, ay + dy * t - py);
  };
  return Math.min(
    toSeg(p1x, p1y, q1x, q1y, q2x, q2y),
    toSeg(p2x, p2y, q1x, q1y, q2x, q2y),
    toSeg(q1x, q1y, p1x, p1y, p2x, p2y),
    toSeg(q2x, q2y, p1x, p1y, p2x, p2y),
  );
}

// Do two paths through the same box cross (come within their half-widths and BOX_CLEAR_M)? Vehicles from the
// same lane never conflict: they queue. Nor do vehicles going into the same lane: they zip-merge as they join it.
export function conflict(a: BoxPath, b: BoxPath): boolean {
  if (a.inKey === b.inKey || a.outKey === b.outKey) return false;
  const need = (a.w + b.w) / 2 + BOX_CLEAR_M;
  const pa = [a.ax, a.ay, a.mx, a.my, a.bx, a.by];
  const pb = [b.ax, b.ay, b.mx, b.my, b.bx, b.by];
  for (let i = 0; i < 4; i += 2)
    for (let k = 0; k < 4; k += 2)
      if (segmentGap(pa[i], pa[i + 1], pa[i + 2], pa[i + 3], pb[k], pb[k + 1], pb[k + 2], pb[k + 3]) < need) return true;
  return false;
}

export class Traffic {
  cars: Car[] = [];
  net: Network = emptyNetwork();
  private nextId = 1;
  private rng: Rng;
  private runs = new Map<number, number>(); // lane key -> index of its first (front) car in this.cars
  private claims = new Map<number, { car: Car; remaining: number }>(); // junction entry -> car nearest it
  private filled = false; // the view has had its first full set of cars
  private lastTarget = 0; // the car count the last maintain() aimed for
  private noWayOut = new Map<number, boolean>(); // road n * 2 + direction -> a one-way road that leads nowhere
  private onward = new Map<number, { road: Road; i: number; dir: 1 | -1; dot: number } | null>(); // road n * 2 + direction -> straight on
  private boxR = new Map<number, number>(); // junction point key -> box radius in metres (0: not a junction)
  private roadJunctions = new Map<number, number[]>(); // road n -> its inner vertices that are junctions
  readonly control = new JunctionControl(); // traffic lights, give way lines and STOP signs

  // Sets the shared clock (seconds) the traffic lights run on: the layer gives wall time, so every visitor sees
  // the same lights. The clock then moves on by each step's dt.
  setClock(seconds: number) {
    this.control.time = seconds;
  }

  // The junctions with lights or signs in the current network, for drawing.
  junctions(): Junction[] {
    return this.control.all();
  }

  constructor(rng: Rng = Math.random) {
    this.rng = rng;
  }

  // Swap in a network (the view moved onto other tiles, or a tile arrived). Roads of tiles still in it are the
  // same objects, so cars on them carry on untouched; cars on tiles that left are dropped (they are far off).
  setNetwork(net: Network, region?: Region, canSpawn?: SpawnCheck) {
    this.net = net;
    this.noWayOut.clear();
    this.onward.clear();
    this.boxR.clear();
    this.roadJunctions.clear();
    this.control.setNetwork(net);
    // The road in the new network: the same object, or the same road built again (same id, same length).
    const inNet = (r: Road): Road | null => {
      const n = net.byId.get(r.id);
      return n && (n === r || Math.abs(n.length - r.length) < 0.05) ? n : null;
    };
    this.cars = this.cars.filter((car) => {
      const road = inNet(car.road);
      if (!road) return false;
      car.road = road;
      if (car.next) {
        const n = inNet(car.next.road);
        if (n && car.next.at === undefined) car.next = { ...car.next, road: n };
        else car.next = undefined;
      }
      if (car.next === null) car.next = undefined; // a tile may have arrived beyond the dead end
      if (car.prev) {
        const p = inNet(car.prev.road);
        if (p) car.prev = { ...car.prev, road: p };
        else car.prev = undefined;
      }
      if (car.boxes) {
        const kept: BoxPath[] = [];
        for (const b of car.boxes) {
          const inRoad = inNet(b.inRoad);
          const outRoad = inNet(b.outRoad);
          // A turn it no longer has a way onto is asked for again.
          if (inRoad && outRoad && (!b.next || car.next)) kept.push({ ...b, inRoad, outRoad, next: b.next ? car.next! : null });
        }
        car.boxes = kept.length ? kept : undefined;
      }
      car.waiting = undefined;
      return true;
    });
    if (region) this.maintain(region, canSpawn);
  }

  // Drops cars that have drifted far from the view and tops the rest up towards the density the roads near
  // the view call for, scaled by `demand` (0..1, see trafficDemand.ts) except on roads whose density is already
  // measured traffic for that hour (Road.timed). After the first fill, new cars only appear
  // where canSpawn allows (off screen), and when demand falls the surplus cars are only removed off screen too.
  //
  // Fast roads and measured ones (see poolOf) each keep a count of their own. Their cars are out of the view in
  // half a minute, while cars in the streets stay: on one shared count the replacements mostly went to the streets,
  // and a motorway drained.
  // Their count runs out to where cars are dropped, past the screen: a tilted view looks a long way up a motorway,
  // and the only place to add cars unseen on their way in is out there.
  maintain(region: Region, canSpawn?: SpawnCheck, demand = 1) {
    const far = region.radiusM * 1.6;
    this.cars = this.cars.filter((c) => this.distanceM(c.road, c.s, region) <= far);

    type Pool = { roads: Road[]; weights: number[]; total: number };
    const pools: Pool[] = [0, 1, 2].map(() => ({ roads: [], weights: [], total: 0 }));
    for (const r of this.net.roads) {
      const [x0, y0, x1, y1] = r.box;
      const dx = Math.max(x0 - region.x, 0, region.x - x1);
      const dy = Math.max(y0 - region.y, 0, region.y - y1);
      const id = poolOf(r);
      if (Math.hypot(dx, dy) / r.perM > (id ? far : region.radiusM)) continue;
      // Time of day once per road: a measured flow has it already, everything else gets the national profile.
      const w = r.density * (r.length / 1000) * (r.oneway === 0 ? 2 : 1) * (r.timed ? 1 : demand);
      const pool = pools[id];
      pool.roads.push(r);
      pool.total += w;
      pool.weights.push(pool.total);
    }
    const total = pools[0].total + pools[1].total + pools[2].total;
    const share = total > MAX_CARS ? MAX_CARS / total : 1;
    const target = Math.min(MAX_CARS, Math.round(total));
    // A jump to somewhere new: fill it all. Measured against the last target too, so a sudden rise in demand
    // (the clock jumped to rush hour) brings its cars in off screen instead of refilling the view.
    if (this.cars.length < Math.min(target, this.lastTarget) * 0.5) this.filled = false;
    this.lastTarget = target;
    const check = this.filled ? canSpawn : undefined;
    for (const [id, { roads, weights, total: sum }] of pools.entries()) {
      const aim = Math.round(sum * share);
      let have = 0;
      for (const c of this.cars) if (poolOf(c.road) === id) have++;
      if (this.filled && canSpawn && have > aim) this.thin(have - aim, id, canSpawn);
      let want = Math.min(aim - have, MAX_CARS - this.cars.length);
      for (let tries = 0; want > 0 && tries < want * 4 + 20; tries++) {
        const pick = this.rng() * sum;
        let lo = 0;
        let hi = weights.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (weights[mid] < pick) lo = mid + 1;
          else hi = mid;
        }
        if (this.spawn(roads[lo], check, id && check ? region : undefined)) want--;
      }
    }
    if (target > 0 && this.cars.length >= target * 0.9) this.filled = true;
    this.sort();
  }

  // Demand has fallen: retire random cars of one pool that are off screen, this many of them. The ones in view
  // drive on and go the same way once they have left it.
  private thin(excess: number, pool: number, offScreen: SpawnCheck) {
    const out: Car[] = [];
    for (const c of this.cars) {
      if (poolOf(c.road) !== pool) continue;
      const p = pointAt(c.road, c.s, [0, 0]);
      if (offScreen(p[0], p[1])) out.push(c);
    }
    const gone = new Set<Car>();
    for (let n = excess, i = out.length; n > 0 && i > 0; n--) {
      const k = Math.floor(this.rng() * i--);
      gone.add(out[k]);
      out[k] = out[i];
    }
    if (gone.size) this.cars = this.cars.filter((c) => !gone.has(c));
  }

  private distanceM(road: Road, s: number, region: Region) {
    const p = pointAt(road, s, [0, 0]);
    return Math.hypot(p[0] - region.x, p[1] - region.y) / road.perM;
  }

  // toward: only a car heading towards this place will do (a new one on a fast road: one that is going away is
  // never seen).
  private spawn(road: Road, canSpawn?: SpawnCheck, toward?: Region): Car | null {
    const dir: 1 | -1 = road.oneway === 0 ? (this.rng() < 0.5 ? 1 : -1) : road.oneway;
    let lane: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
    const s = this.rng() * road.length;
    const r = this.rng();
    const lines = routesFor(road, dir);
    const base = adjustKind(pickKind(road.cls, r), !!road.stops?.length || !!lines?.length, road.cls !== "service" && road.cls !== "minor", (r * 997) % 1);
    const kind = routeKind(base, lines, road.cls !== "service", !!this.routesFull?.(), (r * 7919) % 1);
    if (kind === "cyclist") lane = 1; // keeps to the left
    if (isEmergency(kind) && this.cars.filter((c) => isEmergency(c.kind)).length >= MAX_EMERGENCY) return null; // rare: a few at most
    const spec = VEHICLES[kind];
    const len = spec.length * (spec.lenVar[0] + this.rng() * (spec.lenVar[1] - spec.lenVar[0]));
    if (canSpawn) {
      const p = pointAt(road, s, [0, 0]);
      if (!canSpawn(p[0], p[1])) return null;
      if (toward) {
        const q = pointAt(road, s + dir * 5, [0, 0]);
        if ((q[0] - p[0]) * (toward.x - p[0]) + (q[1] - p[1]) * (toward.y - p[1]) < 0) return null;
      }
    }
    // Not on a stub joined to nothing that is too short to drive up and down: it could never move.
    if (road.length < len + 10 && !this.exits(road, 1).length && !this.exits(road, -1).length) return null;
    // Not on top of another car in the same lane. Ones fed in from out of sight come spaced as the road's density
    // has them, or the whole shortfall would arrive in one bunch.
    const key = laneKey(road, dir, lane);
    const apart = toward ? (FEED_SPACING * 1000 * (road.oneway !== 0 && road.width >= 11 ? 2 : 1)) / road.density : 0;
    for (const o of this.cars) {
      if (o.key === key && Math.abs(o.s - s) < Math.max(apart, (len + o.len) / 2 + spec.minGap + 4)) return null;
    }
    const speedFactor = spec.speed[0] + this.rng() * (spec.speed[1] - spec.speed[0]);
    const car: Car = {
      id: this.nextId++,
      road,
      s,
      dir,
      v: roadSpeed(road, kind) * speedFactor * 0.6,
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
      bus: kind === "bus" ? newBus() : undefined,
    };
    this.takeRoute(car);
    if (lines) this.routed.add(car);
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
  private exits(road: Road, dir: 1 | -1, at?: number): { road: Road; i: number; dir: 1 | -1; dot: number }[] {
    const end = at ?? (dir === 1 ? road.cum.length - 1 : 0);
    const prev = end - dir;
    let hx = road.xs[end] - road.xs[prev];
    let hy = road.ys[end] - road.ys[prev];
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    const out: { road: Road; i: number; dir: 1 | -1; dot: number }[] = [];
    for (const ref of refsAt(this.net, road.xs[end], road.ys[end])) {
      const r = ref.road;
      // Not the end it is at, nor another vertex of its own road on the same spot (some tiles repeat a point there):
      // that would send the car from the end of the road back to the end of the road, for ever.
      if (r === road && Math.abs(r.cum[ref.i] - r.cum[end]) < SAME_SPOT_M) continue;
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
    if (this.busRoutes && car.bus?.route) {
      const exits = (road: Road, dir: 1 | -1, at?: number) => this.exits(road, dir, at);
      const turn = routeTurn(this.busRoutes, car.bus.route, car.road, car.s, car.dir, this.junctionsOn(car.road), exits);
      if (turn) return { ...turn, lane: car.lane };
    }
    const options: Next[] = [];
    const weights: number[] = [];
    let sum = 0;
    for (const e of this.exits(car.road, car.dir)) {
      let lane = car.lane;
      if (e.road.oneway !== 0 && e.road.width >= 11 && car.kind !== "cyclist" && this.rng() < 0.2) lane = (lane * -1) as 1 | -1;
      options.push({ road: e.road, i: e.i, dir: e.dir, lane, dot: e.dot });
      const w =
        ((e.dot + 1) ** 3 + 0.02) * (this.leadsNowhere(e.road, e.dir) ? DEAD_END_WEIGHT : 1) * (car.bus ? roadWeight(e.road.stops, car.bus.route) : 1);
      sum += w;
      weights.push(sum);
    }
    if (!options.length) return null;
    const pick = this.rng() * sum;
    for (let k = 0; k < options.length; k++) if (pick <= weights[k]) return options[k];
    return options[options.length - 1];
  }

  // London's bus routes (busRouteMatch.ts). Set by the layer; none in tests that do not need them.
  busRoutes: RouteIndex | null = null;
  routesFull: (() => boolean) | null = null;

  // A bus takes the number of a route that runs where it is, and London's colour.
  private takeRoute(car: Car) {
    if (!car.bus || !this.busRoutes) return;
    car.bus.route = routeHere(this.busRoutes, car.bus.route, car.road, car.s, car.dir, this.rng);
    if (car.bus.route) car.colour = 0;
  }

  private routed = new WeakSet<Car>(); // cars the route data has had its say on, once each

  // Route data has arrived after cars set off: those on routes get their share of buses, as new ones would.
  addBuses() {
    for (const car of this.cars) {
      const lines = routesFor(car.road, car.dir);
      if (!lines || this.routed.has(car)) continue;
      this.routed.add(car);
      if (car.road.cls === "service" || car.boxes || car.waiting || routeKind(car.kind, lines, true, false, this.rng()) !== "bus" || car.bus) continue;
      const len = VEHICLES.bus.length;
      // Only where the longer vehicle fits between its neighbours.
      if (this.cars.some((o) => o !== car && o.road === car.road && o.dir === car.dir && Math.abs(o.s - car.s) < (len + o.len) / 2 + VEHICLES.bus.minGap)) continue;
      Object.assign(car, { kind: "bus", len, colour: 0, bus: newBus(), speedFactor: VEHICLES.bus.speed[0] });
      this.takeRoute(car);
    }
  }

  // The rearmost car in that lane of that road that is at or ahead of a point on it. "At" matters: a car standing
  // right on a junction is still in the way of the ones coming on behind it.
  private rearmostAhead(key: number, prog: number, not: Car): Car | null {
    const start = this.runs.get(key);
    if (start === undefined) return null;
    let found: Car | null = null;
    for (let i = start; i < this.cars.length && this.cars[i].key === key; i++) {
      const c = this.cars[i];
      if (c.prog < prog) break;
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

  // A road is often cut into pieces a few metres long, so the car in front may be two or three of them on. Looks
  // past an empty next road, straight ahead only (where it turns after that is not chosen yet).
  private beyond(car: Car, n: Next, remaining: number): { car: Car; gap: number } | null {
    let { road, dir } = n;
    let dist = remaining + (dir === 1 ? road.length - road.cum[n.i] : road.cum[n.i]); // to the end of that road
    for (let hops = 0; hops < 4 && dist < SEE_AHEAD_M; hops++) {
      const on = this.straightOn(road, dir);
      if (!on) break;
      const entry = on.road.cum[on.i] * on.dir;
      const lead = this.rearmostAhead(laneKey(on.road, on.dir, n.lane), entry, car);
      if (lead) return { car: lead, gap: dist + (lead.prog - entry) - (lead.len + car.len) / 2 };
      ({ road, dir } = on);
      dist += dir === 1 ? road.length - road.cum[on.i] : road.cum[on.i];
    }
    return null;
  }

  // The road that carries straight on from this end, or null at a dead end or where it only turns.
  private straightOn(road: Road, dir: 1 | -1) {
    const k = road.n * 2 + (dir === 1 ? 0 : 1);
    let v = this.onward.get(k);
    if (v === undefined) {
      v = null;
      for (const e of this.exits(road, dir)) if (e.dot > 0.9 && (!v || e.dot > v.dot)) v = e;
      this.onward.set(k, v);
    }
    return v;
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
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      if (i && this.cars[i - 1].key === car.key) continue; // only the front of a lane: the rest follow it
      const n = car.next;
      // A car held at a light or sign, or waiting its turn in the box, is not about to join: nothing waits for it
      // (a car with the green must not stand behind one at a red).
      if (!n || car.held) continue;
      const remaining = toLeave(car);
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
    // Not one from its own lane: those queue behind one another, and the one in front must not wait for one behind.
    if (held && held.car !== car && held.car.key !== car.key) {
      gap = remaining - held.remaining - (car.len + held.car.len) / 2;
      v = held.car.v;
    }
    // Traffic already on that road, coming up to where this car joins it.
    const committed = remaining - car.len / 2 < (car.v * car.v) / (2 * spec.decel) + 0.3;
    if (!committed) {
      const entry = n.road.cum[n.i] * n.dir;
      const c = this.frontmostBehind(laneKey(n.road, n.dir, n.lane), entry, car);
      const giveWayS = car.wait > MAX_WAIT_S ? 0.8 : GIVE_WAY_S; // after a long wait, take a smaller gap
      // After a long wait, a car crawling in a jam short of the junction lets this one in, as drivers do, if it
      // has the room to stop.
      const letIn = car.wait > MAX_WAIT_S && !!c && c.v < 3 && entry - c.prog - c.len / 2 > 0.5 + (c.v * c.v) / (2 * VEHICLES[c.kind].decel);
      if (c && !letIn && entry - c.prog - c.len / 2 < c.v * giveWayS + 4) {
        const line = remaining - car.len / 2 + spec.minGap - 0.5;
        if (line < gap) {
          gap = line;
          v = 0;
        }
      }
    }
    return gap === Infinity ? null : { gap, v };
  }

  // The box radius at a point, or 0 if fewer than three road arms meet there (a road end is one arm, a road
  // passing through two).
  private boxRadius(x: number, y: number): number {
    const key = nodeKey(x, y);
    let r = this.boxR.get(key);
    if (r !== undefined) return r;
    let arms = 0;
    let width = 0;
    for (const ref of refsAt(this.net, x, y)) {
      arms += ref.i > 0 && ref.i < ref.road.cum.length - 1 ? 2 : 1;
      width = Math.max(width, ref.road.width);
    }
    r = arms >= 3 ? Math.max(BOX_MIN_R, width / 2) : 0;
    this.boxR.set(key, r);
    return r;
  }

  // The inner vertices of a road where other roads meet it.
  private junctionsOn(road: Road): number[] {
    let list = this.roadJunctions.get(road.n);
    if (!list) {
      list = [];
      for (let i = 1; i < road.cum.length - 1; i++) if (this.boxRadius(road.xs[i], road.ys[i]) > 0) list.push(i);
      this.roadJunctions.set(road.n, list);
    }
    return list;
  }

  // The next junction point ahead of the car's middle: an inner vertex of its road, or the end it is heading
  // for. Its distance from the car's middle, and the vertex.
  private nextJunction(car: Car): { i: number; atEnd: boolean; dist: number; r: number } | null {
    const { road, dir, s } = car;
    const list = this.junctionsOn(road);
    // Where it turns off part way counts as the end of the road: its path goes on to car.next.
    const inner = (i: number) => ({ i, atEnd: car.next?.at === i, dist: (road.cum[i] - s) * dir, r: this.boxR.get(nodeKey(road.xs[i], road.ys[i]))! });
    if (dir === 1) {
      for (const i of list) if (road.cum[i] > s) return inner(i);
    } else {
      for (let k = list.length - 1; k >= 0; k--) if (road.cum[list[k]] < s) return inner(list[k]);
    }
    const end = dir === 1 ? road.cum.length - 1 : 0;
    const r = this.boxRadius(road.xs[end], road.ys[end]);
    return r > 0 ? { i: end, atEnd: true, dist: dir === 1 ? road.length - s : s, r } : null;
  }

  // The car's path through the box at vertex i of its road: on along its road, or off the end onto car.next.
  private boxPath(car: Car, i: number, atEnd: boolean, r: number): BoxPath | null {
    const { road, dir } = car;
    const p = i - dir;
    let hx = road.xs[i] - road.xs[p];
    let hy = road.ys[i] - road.ys[p];
    let l = Math.hypot(hx, hy) || 1;
    hx /= l;
    hy /= l;
    let ox: number;
    let oy: number;
    let offOut: number;
    let outRoad = road;
    let outProg = road.cum[i] * dir;
    const width = VEHICLES[car.kind].width;
    if (atEnd) {
      const n = car.next;
      if (!n) return null;
      const j = n.i + n.dir;
      ox = n.road.xs[j] - n.road.xs[n.i];
      oy = n.road.ys[j] - n.road.ys[n.i];
      offOut = laneOffset(n.road, n.lane, width);
      outRoad = n.road;
      outProg = n.road.cum[n.i] * n.dir;
    } else {
      ox = road.xs[i + dir] - road.xs[i];
      oy = road.ys[i + dir] - road.ys[i];
      offOut = car.offset;
    }
    l = Math.hypot(ox, oy) || 1;
    ox /= l;
    oy /= l;
    const off = car.offset;
    // Left of a heading (fx, fy), in x-east, y-south space, is (fy, -fx).
    return {
      key: nodeKey(road.xs[i], road.ys[i]),
      inKey: laneKey(road, dir, car.lane),
      outKey: atEnd ? laneKey(car.next!.road, car.next!.dir, car.next!.lane) : laneKey(road, dir, car.lane),
      r,
      ax: -hx * r + hy * off,
      ay: -hy * r - hx * off,
      mx: (hy * off + oy * offOut) / 2,
      my: (-hx * off - ox * offOut) / 2,
      bx: ox * r + oy * offOut,
      by: oy * r - ox * offOut,
      w: width,
      next: atEnd ? car.next! : null,
      inRoad: road,
      outRoad,
      outProg,
    };
  }

  // Drops the boxes a car is clear of: its back is past the box on the road out, or it has moved on.
  private releaseBoxes(car: Car) {
    if (!car.boxes) return;
    car.boxes = car.boxes.filter((b) => {
      if (car.road === b.outRoad && car.road !== b.inRoad) return car.s * car.dir - car.len / 2 < b.outProg + b.r;
      if (car.road === b.inRoad) {
        if (b.next) return car.next === b.next; // still before the end, on the same turn
        return car.s * car.dir - car.len / 2 < b.outProg + b.r;
      }
      return false;
    });
    if (!car.boxes.length) car.boxes = undefined;
  }

  // How far ahead the car must stop for a junction box it may not enter yet (as a gap to a stopped vehicle at
  // the line), or null if it may go on. Reserves the box when it can.
  private boxGap(car: Car, ahead: Car | null, held: Map<number, { car: Car; path: BoxPath }[]>, dt: number): number | null {
    const j = this.nextJunction(car);
    if (!j) {
      car.waiting = undefined;
      return null;
    }
    const spec = VEHICLES[car.kind];
    const line = j.dist - car.len / 2 - j.r; // from its front to the line
    const reach = (car.v * car.v) / (2 * spec.decel) + car.v * 0.5 + 3;
    const key = nodeKey(car.road.xs[j.i], car.road.ys[j.i]);
    // Lights and signs: a stop at the line, or (give way) a duty to wait for main road traffic below.
    const duty = this.control.duty(car, j.i, j.atEnd, j.r, line, dt, spec.hardBrake);
    if (duty === DUTY_STOP) {
      // Held back: whatever turn it had reserved is given up, so the others can use the box meanwhile.
      if (car.boxes) {
        car.boxes = car.boxes.filter((b) => !(b.key === key && b.inRoad === car.road));
        if (!car.boxes.length) car.boxes = undefined;
      }
      const list = held.get(key);
      const at = list ? list.findIndex((h) => h.car === car) : -1;
      if (list && at >= 0) list.splice(at, 1);
      car.waiting = undefined;
      return line + spec.minGap - 0.3;
    }
    if (line > reach) {
      car.waiting = undefined;
      return null;
    }
    if (car.boxes?.some((b) => b.key === key && b.inRoad === car.road)) return null; // already has it
    // Behind a vehicle in its lane that has not got this box yet: that one asks first.
    if (ahead && (ahead.s - car.road.cum[j.i]) * car.dir < 0 && !ahead.boxes?.some((b) => b.key === key)) {
      car.waiting = undefined;
      return null;
    }
    const path = car.waiting?.key === key && car.waiting.next === (j.atEnd ? car.next : null) ? car.waiting : this.boxPath(car, j.i, j.atEnd, j.r);
    if (!path) return null;
    // Already over the line without ever asking (it was placed there, or the roads changed under it): it is in.
    let go = line < 0 && car.waiting === undefined;
    if (!go) {
      go = true;
      for (const h of held.get(key) ?? []) {
        if (h.car === car) continue;
        // Into one lane from two roads they zip-merge, unless the one holding the box has stopped in it.
        const stoppedInWay = h.car.v < 0.5 && h.path.outKey === path.outKey && h.path.inKey !== path.inKey;
        if (stoppedInWay || conflict(path, h.path)) go = false;
      }
      if (go && j.atEnd && car.next) {
        // Not into a jam on the road out: it would sit in the box and block it.
        const n = car.next;
        const entry = n.road.cum[n.i] * n.dir;
        const lead = this.rearmostAhead(laneKey(n.road, n.dir, n.lane), entry, car);
        // Only for so long: round a one-way loop the jam ahead can be this car's own queue, and then nothing on the
        // loop moves until it takes up what room there is.
        if (lead && lead.v < 2 && (car.jamWait ?? 0) < JAM_PATIENCE_S && lead.prog - entry - lead.len / 2 < car.len + spec.minGap + 1) {
          car.jamWait = (car.jamWait ?? 0) + dt;
          car.waiting = undefined;
          return line + spec.minGap - 0.3;
        }
      }
      // A car giving way waits while a main road car that would cross it is coming up (until it has waited long).
      if (go && duty === DUTY_YIELD && (car.boxWait ?? 0) < MAX_WAIT_S) {
        for (const a of this.control.priorityCars(key)) {
          if (a.car === car) continue;
          const ap = a.car.boxes?.find((b) => b.key === key) ?? (a.car.next !== undefined ? this.boxPath(a.car, a.i, a.atEnd, a.r) : null);
          if (ap && conflict(path, ap)) go = false;
        }
      }
      // A vehicle that has waited a while goes before newer arrivals that would cross it.
      if (go)
        for (const w of this.boxWaiting.get(key) ?? [])
          if (w !== car && (w.boxWait ?? 0) > BOX_PATIENCE_S && (w.boxWait ?? 0) > (car.boxWait ?? 0) && w.waiting && conflict(path, w.waiting)) go = false;
      if (!go && (car.boxWait ?? 0) > BOX_FORCE_S) go = true;
    }
    if (go) {
      (car.boxes ??= []).push(path);
      const list = held.get(key);
      if (list) list.push({ car, path });
      else held.set(key, [{ car, path }]);
      car.waiting = undefined;
      car.boxWait = 0;
      return null;
    }
    car.waiting = path;
    car.boxWait = (car.boxWait ?? 0) + dt;
    return line + spec.minGap - 0.3;
  }

  private boxWaiting = new Map<number, Car[]>(); // junction point key -> vehicles waiting for it, last step
  gaveUp = 0; // vehicles removed for standing too long (see STUCK_S)
  // Pedestrians on a crossing: cars stop short of it (see trafficRoadUsers.ts). Set by the layer; none in tests.
  crossings: CrossingSource | null = null;
  // Trams: cars stop short of one, and of the track it is about to cover (trafficTrams.ts). Set by the layer.
  trams: CrossingSource | null = null;

  // On a wide one-way road the stop may be beside the other lane: move over if there is room, else pass it by.
  private moveToSide(car: Car, side: 1 | -1): boolean {
    if (car.road.oneway === 0 || car.road.width < 11 || car.lane === side) return true;
    if (!this.clearAt(car.road, car.dir, side, car.s, car)) return false;
    car.lane = side;
    return true;
  }

  // May buses use a stop at s on this road? Not if a junction is right beside it: a bus waiting there would block it.
  private stopUsable(road: Road, s: number): boolean {
    for (const i of this.junctionsOn(road)) if (Math.abs(road.cum[i] - s) < JUNCTION_CLEAR_M) return false;
    return true;
  }

  private planPassOf(car: Car, bus: Car): Around | null {
    const { road, dir } = car;
    return planPass(car, bus, {
      cars: this.cars,
      width: widthOf,
      accel: VEHICLES[car.kind].accel,
      junctionsAt: this.junctionsOn(road).map((i) => road.cum[i]),
      clearAhead: this.crossings?.gapFor(car) ?? Infinity,
      takeOtherLane: () => {
        const lane = (car.lane * -1) as 1 | -1;
        if (!this.clearAt(road, dir, lane, car.s, car)) return false;
        car.lane = lane;
        return true;
      },
    });
  }

  step(dt: number) {
    if (dt <= 0) return;
    this.control.step(dt);
    this.sort();
    this.claimEntries();
    const cars = this.cars;
    let dead: Set<Car> | null = null;
    // Who holds and who waits for each junction box, from the end of the last step.
    const held = new Map<number, { car: Car; path: BoxPath }[]>();
    this.boxWaiting.clear();
    for (const car of cars) {
      this.releaseBoxes(car);
      for (const path of car.boxes ?? []) {
        const list = held.get(path.key);
        if (list) list.push({ car, path });
        else held.set(path.key, [{ car, path }]);
      }
      if (car.waiting) {
        const list = this.boxWaiting.get(car.waiting.key);
        if (list) list.push(car);
        else this.boxWaiting.set(car.waiting.key, [car]);
      }
    }

    // Vehicles passing a standing bus, and the buses that must wait for them.
    const passers: Car[] = [];
    const passed = new Set<Car>();
    for (const car of cars) {
      const around = car.around;
      if (!around) continue;
      if (!stepPass(car, around, laneOffset(car.road, car.lane, widthOf(car)), dt)) {
        car.around = undefined;
        continue;
      }
      if (!around.past) passed.add(around.bus);
      if (around.encroaches && car.offset * around.bus.bus!.side - widthOf(car) / 2 < 0) passers.push(car);
    }

    // Speeds, from the positions at the start of the step.
    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      const spec = VEHICLES[car.kind];
      if (car.next === undefined) car.next = this.choose(car);
      const remaining = toLeave(car);
      let v0 = roadSpeed(car.road, car.kind) * car.speedFactor;
      let gap = Infinity;
      let leadV = 0;
      let lead: Car | null = null; // the rear car on the road it is about to take
      let leadGap = Infinity; // and how far off that one is
      let j = i - 1;
      // A bus it is already to the side of is not in its way.
      if (car.around && cars[j] === car.around.bus && beside(car, car.around.bus, widthOf)) j--;
      const ahead = j >= 0 && cars[j].key === car.key ? cars[j] : null;
      if (ahead) {
        gap = ahead.prog - car.prog - (ahead.len + car.len) / 2;
        leadV = ahead.v;
      }
      const aheadGap = gap;
      // Turning off part way: it joins the other road even with traffic ahead of it on this one.
      if (car.next && (!ahead || car.next.at !== undefined)) {
        const n = car.next;
        const entry = n.road.cum[n.i] * n.dir;
        lead = this.rearmostAhead(laneKey(n.road, n.dir, n.lane), entry, car);
        if (lead) {
          leadGap = remaining + (lead.prog - entry) - (lead.len + car.len) / 2;
          if (leadGap < gap) {
            gap = leadGap;
            leadV = lead.v;
          }
        } else {
          const far = this.beyond(car, n, remaining);
          if (far) {
            lead = far.car;
            leadGap = far.gap;
            if (far.gap < gap) {
              gap = far.gap;
              leadV = lead.v;
            }
          }
        }
        v0 = Math.min(v0, cornerSpeed(n.dot, remaining - car.len / 2, spec.decel));
        const j = this.junctionLeader(car, remaining);
        if (j && j.gap < gap) {
          gap = j.gap;
          leadV = j.v;
        }
        if (j && car.v < 0.5) car.wait += dt;
      } else if (!ahead && !runsOff(car)) {
        // Dead end: pull up at the end, as if behind a parked car there.
        gap = remaining - car.len / 2 + spec.minGap - DEAD_END_STOP_M;
      }
      // A standing bus just ahead (directly, or past one that is going round it): go round, or wait well back.
      const standing = ahead?.around?.bus ?? (ahead?.bus && ahead.bus.dwell > 0 ? ahead : null);
      if (car.around) {
        const bus = car.around.bus;
        v0 = Math.min(v0, PASS_SPEED);
        if (!car.around.past && !beside(car, bus, widthOf)) {
          const g = bus.prog - car.prog - (bus.len + car.len) / 2 + spec.minGap - 0.8;
          if (g < gap) {
            gap = g;
            leadV = 0;
          }
        }
      } else if (standing && !car.bus) {
        const room = standing.prog - car.prog - (standing.len + car.len) / 2 - STAND_BACK_M;
        const plan = room < 25 ? this.planPassOf(car, standing) : null;
        if (plan) car.around = plan;
        else if (room < gap) {
          gap = room;
          leadV = 0;
        }
      }
      if (passers.length) {
        const g = gapToPassers(car, passers);
        if (g < gap) {
          gap = g;
          leadV = 0;
        }
      }
      if (car.bus && car.leaving === undefined) {
        const b = car.bus;
        if (!b.route && car.road.busRoutes) {
          this.takeRoute(car); // the routes arrived after it did
          if (b.route && !car.boxes) car.next = this.choose(car);
        }
        if (b.dwell > 0) {
          // Standing at a stop: the wait runs down, and the bus pulls out when it is over.
          b.dwell -= dt;
          car.v = 0;
          car.braking = true;
          car.brake = easeBrake(car.brake, true, dt);
          if (b.dwell <= 0 && passed.has(car)) b.dwell = 0.01; // let them by first
          else if (b.dwell <= 0) endDwell(b);
          continue;
        }
        const plan = planStop(car, spec.minGap, dt, this.rng, (st, side) => this.stopUsable(car.road, st.s) && this.moveToSide(car, side));
        if (plan) {
          if (plan.arrived) {
            startDwell(b, this.rng);
            car.v = 0;
            continue;
          }
          if (plan.gap < gap) {
            gap = plan.gap;
            leadV = 0;
          }
        }
        updatePull(car, laneOffset(car.road, car.lane, spec.width), spec.width, !!plan?.near);
      }
      if (this.crossings) {
        const crossing = this.crossings.gapFor(car);
        if (crossing < gap) {
          gap = crossing;
          leadV = 0;
        }
      }
      if (this.trams) {
        const tram = this.trams.gapFor(car);
        if (tram < gap) {
          gap = tram;
          leadV = 0;
        }
      }
      car.held = false;
      if (car.leaving === undefined) {
        const box = this.boxGap(car, ahead, held, dt);
        car.held = box !== null;
        if (box !== null && box < gap) {
          gap = box;
          leadV = 0;
        }
      }
      const sStar = spec.minGap + Math.max(0, car.v * spec.headway + (car.v * (car.v - leadV)) / (2 * Math.sqrt(spec.accel * spec.decel)));
      const free = 1 - (car.v / Math.max(v0, 0.1)) ** 4;
      const acc = gap === Infinity ? spec.accel * free : spec.accel * (free - (sStar / Math.max(gap, 0.1)) ** 2);
      const v0Speed = car.v;
      car.v = Math.max(0, car.v + Math.max(-spec.hardBrake, Math.min(spec.accel, acc)) * dt);
      // Never into the car in front, whatever the braking limit says: in its lane, or just round the junction.
      // The first line holds the nearest obstacle of any kind (a zip merge, a line) to that car's speed; the other
      // two hold each car by its own gap, as one turning off part way has both and the nearer may be either.
      if (ahead || lead) car.v = Math.min(car.v, Math.max(0, gap - 0.5) / dt + (ahead ?? lead!).v);
      if (ahead) car.v = Math.min(car.v, Math.max(0, aheadGap - 0.5) / dt + ahead.v);
      if (lead) car.v = Math.min(car.v, Math.max(0, leadGap - 0.5) / dt + lead.v);
      // The brake lights follow the acceleration that was really applied (after all the limits above).
      car.braking = brakeOn(car.braking, (car.v - v0Speed) / dt, car.v);
      car.brake = easeBrake(car.brake, car.braking, dt);
    }

    for (let i = 0; i < cars.length; i++) {
      const car = cars[i];
      // By where it is, not what it has driven: one turning to and fro on a stub is just as stuck.
      if (!car.mark || car.mark.road !== car.road || Math.abs(car.s - car.mark.s) > STUCK_MOVE_M) {
        car.mark = { road: car.road, s: car.s };
        car.stood = 0;
      } else car.stood = (car.stood ?? 0) + dt;
      const front = !i || cars[i - 1].key !== car.key;
      if (car.leaving === undefined && car.stood > (front ? STUCK_S : STUCK_S * 1.5)) {
        car.leaving = LEAVE_S;
        this.gaveUp++;
      }
      car.s += car.dir * car.v * dt;
      for (let hops = 0; hops < 4 && toLeave(car) < 0; hops++) {
        if (!this.pass(car)) break;
        car.wait = 0;
        car.jamWait = 0;
      }
      // A dead end: turn round once stopped (two-way), or leave (one-way).
      if (car.leaving !== undefined) {
        car.leaving -= dt;
        if (car.leaving <= 0) (dead ??= new Set()).add(car);
      } else if (car.inTheWay) {
        car.inTheWay = false;
        if (car.road.oneway === 0 && this.clearAt(car.road, (car.dir * -1) as 1 | -1, car.lane, car.s, car)) this.turnRound(car);
        else car.leaving = LEAVE_S;
      } else if (car.next === null) {
        const remaining = toLeave(car);
        if (runsOff(car)) {
          if (remaining <= car.len / 2) car.leaving = LEAVE_S;
        } else if (remaining <= car.len / 2 + DEAD_END_STOP_M + 0.5 && car.v < 0.5) {
          car.wait += dt;
          if (car.road.oneway !== 0) car.leaving = LEAVE_S; // shrinks away, so it does not just vanish
          else if (this.clearAt(car.road, (car.dir * -1) as 1 | -1, car.lane, car.s, car)) this.turnRound(car);
          // No room to turn for a long time (a short stub full both ways): it goes, or neither side ever moves.
          else if (car.wait > TURN_PATIENCE_S) car.leaving = LEAVE_S;
        }
      }
      car.uturn = Math.max(0, car.uturn - dt);
      const settle = Math.exp(-dt * SETTLE_PER_S);
      car.jx *= settle;
      car.jy *= settle;
      const out = car.around && !car.around.past ? car.around.line : null;
      const want = out ?? laneOffset(car.road, car.lane, VEHICLES[car.kind].width) + (car.bus?.pull ?? 0);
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
    const from = leaveS(car);
    const over = -toLeave(car);
    const next = car.next;
    if (!next) {
      car.s = from;
      return false;
    }
    car.around = undefined;
    this.shift(car, () => {
      car.prev = { road, s: from, dir: car.dir, entry: next.road.cum[next.i] };
      car.road = next.road;
      car.dir = next.dir;
      car.lane = next.lane;
      car.s = next.road.cum[next.i] + next.dir * over;
      this.takeRoute(car);
      car.next = this.choose(car);
    });
    return true;
  }

  private turnRound(car: Car) {
    car.boxes = undefined;
    car.waiting = undefined;
    car.around = undefined;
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
