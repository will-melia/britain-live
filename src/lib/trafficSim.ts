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
// - Vehicles whose paths cross at a junction take turns through its box (trafficBoxes.ts, and BOX_PATIENCE_S
//   here), so none drive through another. None goes in unless there is a place to get to on the far side, so a
//   queue does not stand across a junction. This is the basic rule everywhere; the two below only hold cars back
//   before it.
// - Traffic lights (trafficJunctions.ts decides which junctions have them, from the road classes): a car stops
//   at the stop line on red or amber unless it is too close to stop comfortably, and goes on green. Red and
//   amber follow a fixed cycle read off a shared clock (Traffic.setClock), the same for every visitor and
//   whatever the frame rate. A car that has stood a long time at a red goes anyway, so nothing locks up.
// - Signs: where a minor road meets a better one, its cars give way (or stop first, at a STOP sign) and enter
//   the box only when no conflicting main road car is within a few seconds of it, until they have waited
//   MAX_WAIT_S; main road cars never wait for them. Junctions of roads of one class have no sign.

import { emptyNetwork, latOf, lonOf, refsAt, type Network, type Road } from "./trafficNetwork.ts";
import { DUTY_NONE, DUTY_STOP, DUTY_YIELD, JunctionControl, type Junction, type SignState } from "./trafficJunctions.ts";
import { conflict, JunctionMap, type BoxPath, type RoadJunction } from "./trafficBoxes.ts";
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
const SPOT_M = 25; // cells for finding cars near a place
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
// Junction boxes (trafficBoxes.ts). Each vehicle asks for one once it is within comfortable braking distance of the
// line, and gets it only if no vehicle holding it has a way through that crosses its own, and there is room for it
// beyond. Vehicles in the same lane follow each other through; opposite streams on a two-way road do not conflict,
// so they keep flowing. A vehicle that has stopped short of a box it holds gives it up. One that has waited
// BOX_PATIENCE_S goes before newer arrivals that would cross it, and after BOX_FORCE_S it goes in spite of the
// signs and of anyone not yet in the box (never into one that is), so nothing locks up.
const BOX_PATIENCE_S = 6;
// Whatever the rules above have let through, a slow vehicle does not move into the body of another across its path
// (guardGap): paths cross between junction points, and a queue can end in a junction. Two that are each in the
// other's way, or one held this long, go on, so nothing locks up.
const GUARD_V = 9; // m/s, faster than this it is on open road, where the queue rules are enough
const GUARD_PATIENCE_S = 6;
const GUARD_CELL_M = 14;
const BOX_FORCE_S = 20;
const JAM_PATIENCE_S = 45; // then it moves up into a jammed road out after all
const JAM_V = 2; // m/s, a vehicle beyond a box going slower than this is a queue
const LINE_LOOK_M = 30; // how far past a box the next one's stop line still counts
export const LEAVE_S = 0.5; // a vehicle stuck at the end of a one-way road shrinks away over this long
const DEAD_END_WEIGHT = 0.01; // how much less likely a turn into a one-way road with no way out is
// And into a two-way one: hardly ever a stub too short to turn round on, less often a cul-de-sac.
const stubWeight = (length: number) => (length < 12 ? 0.01 : length < 60 ? 0.15 : 0.5);

// Where the cars are put. Streets (not motorways, trunk roads or measured ones, which have their own densities)
// carry several times their base density round the middle of the view, where a vehicle is big enough on screen to
// be seen, tapering to less than it at the edges: each car costs the same to run wherever it is. Built-up areas
// get the whole boost, open country some of it. Time of day scales all of it, as before.
export const FOCUS_M = 350; // full boost this far from the middle
export const EDGE_M = 750; // and the far share from here out
const STREET_BOOST: Record<string, number> = { primary: 2.6, secondary: 2.8, tertiary: 3.2, minor: 3.2, service: 1.6 };
const RURAL_BOOST = 1.4;
const FAR_SHARE = 0.6;
// Away from the middle, street traffic leans towards it at junctions, or a few minutes of driving about would
// spread the cars evenly again.
const STEER_FROM_M = 250;
const STEER_TO_M = 650;
const STEER = 1.2;
const FEED_SPACING = 0.6; // how close, as a share of the average spacing, cars fed into town may be placed
// An open road is topped up out of sight wherever it has a gap this share of the average spacing, which
// comes out at about its density (cars placed only in gaps never pack as tightly as the gap asks).
const FEED_GAP = 0.8;
// Unmeasured motorways have two streams per carriageway but the spacing check covers both lanes.
const MOTORWAY_GAP = FEED_GAP / 2;

// at: a bus on a route may leave its road part way, at that vertex of it, instead of at the end.
// then: the turn after this one (null: a dead end), chosen early when a junction box reaches that far.
export type Next = { road: Road; i: number; dir: 1 | -1; lane: 1 | -1; dot: number; at?: number; then?: Next | null };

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
  // Where its body was at the start of this step, in Mercator, and the way it faced, for others to keep out of.
  px?: number;
  py?: number;
  pfx?: number;
  pfy?: number;
  inPath?: Car; // the one whose body it is stopped short of
  inPathFor?: number; // and for how long it has been stopped so
};

// Where along its road a car leaves it, and how far off that is.
export const leaveS = (car: Car) => (car.next?.at !== undefined ? car.road.cum[car.next.at] : car.dir === 1 ? car.road.length : 0);
export const toLeave = (car: Car) => (leaveS(car) - car.s) * car.dir;
const widthOf = (car: Car) => VEHICLES[car.kind].width;
// At the end of a one-way fast road (where the loaded roads stop) a car drives off at speed: braking to a stop
// there, as at any other dead end, backed a motorway's traffic up into the view.
const runsOff = (car: Car) => car.next === null && car.road.oneway !== 0 && isFast(car.road);
// Which count a road's cars belong to (see maintain): 0 for streets. The rest are the roads where what drives is soon
// gone: 1 open road, where traffic runs through (motorways, and trunk or measured roads out of town), 2 trunk or
// measured roads in town, where it queues at junctions; 3 and 4 the same with measured traffic, which time of day
// does not scale.
const poolOf = (road: Road) => {
  if (!road.timed && road.cls !== "motorway" && road.cls !== "trunk") return 0;
  return (road.cls === "motorway" || !road.builtUp ? 1 : 2) + (road.timed ? 2 : 0);
};
const POOLS = 5;
const isOpen = (pool: number) => pool === 1 || pool === 3;
const isFast = (road: Road) => poolOf(road) > 0;

// How many times its base density a street carries, by how far its middle is from the middle of the view.
export function focusWeight(road: Road, region: Region): number {
  const [x0, y0, x1, y1] = road.box;
  const d = Math.hypot((x0 + x1) / 2 - region.x, (y0 + y1) / 2 - region.y) / road.perM;
  const near = road.builtUp ? (STREET_BOOST[road.cls] ?? 1) : RURAL_BOOST;
  return near + (FAR_SHARE - near) * smooth(FOCUS_M, EDGE_M, d);
}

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
const PROBE: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };

const bodyCell = (x: number, y: number, perM: number) => Math.floor(x / (GUARD_CELL_M * perM)) * 4194304 + Math.floor(y / (GUARD_CELL_M * perM));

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

type Turn = { road: Road; i: number; dir: 1 | -1; dot: number; ox: number; oy: number };

// A junction on the way ahead: the vertex of the road it is on, how far the middle of the car is from it, which
// leg of the way it is on (0: the road the car is on), and the turn made there (null: straight on).
type Visit = { j: RoadJunction; road: Road; dir: 1 | -1; lane: 1 | -1; dist: number; leg: number; turn: Next | null };
// Where a walk along a car's way has got to.
type Walk = { road: Road; dir: 1 | -1; lane: 1 | -1; from: number; base: number; turn: Next | null | undefined; via: Next | null; trail: Road[] };

// Whether a vehicle has got any part of itself into a box it holds.
function entered(car: Car, b: BoxPath): boolean {
  const at = b.roads.indexOf(car.road);
  const first = b.roads.indexOf(b.inRoad);
  return at > first || (at === first && car.s * car.dir + car.len / 2 > b.inProg);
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
  private boxes: JunctionMap | null = null; // where the junction boxes are, made when first needed
  private roadJunctions = new Map<number, number[]>(); // road n -> its inner vertices that are junctions
  private focus: Region | null = null; // the middle of the view, from the last maintain()
  // All roads must share a scale for spatial lookups. Even adjoining tiles have different metres per Mercator unit.
  private gridScale = 1;
  private spots = new Map<number, Car[]>(); // cars by where they are, while maintain() places new ones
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
    this.gridScale = net.roads[0]?.perM ?? 1;
    this.noWayOut.clear();
    this.onward.clear();
    this.boxes = null;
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
        const again = (next: Next): Next | undefined => {
          const n = inNet(next.road);
          return n && next.at === undefined ? { ...next, road: n, then: next.then ? again(next.then) : undefined } : undefined;
        };
        car.next = again(car.next);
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
          const roads = b.roads.map(inNet);
          const inRoad = inNet(b.inRoad);
          const outRoad = inNet(b.outRoad);
          if (inRoad && outRoad && roads.every((r) => r !== null)) kept.push({ ...b, roads: roads as Road[], inRoad, outRoad });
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
  // measured traffic for that hour (Road.timed). Streets carry more round the middle of the view (see FOCUS_M).
  // After the first fill, new cars only appear where canSpawn allows (off screen), and when demand falls the
  // surplus cars are only removed off screen too.
  //
  // Fast roads and measured ones (see poolOf) keep counts of their own. Their cars are out of the view in
  // half a minute, while cars in the streets stay: on one shared count the replacements mostly went to the streets,
  // and a motorway drained. Open roads are topped up wherever a stretch out of sight has a gap, not at random along
  // their length: a one-way road fed at random is thin at its start and crowded at its end, and the view can be
  // anywhere along it. Their count runs out to where cars are dropped, past the screen: a tilted view looks a long
  // way up a motorway, and the only place to add cars unseen on their way in is out there.
  maintain(region: Region, canSpawn?: SpawnCheck, demand = 1) {
    this.focus = region;
    const far = region.radiusM * 1.6;
    this.cars = this.cars.filter((c) => this.distanceM(c.road, c.s, region) <= far);

    type Pool = { roads: Road[]; weights: number[]; total: number };
    const pools: Pool[] = Array.from({ length: POOLS }, () => ({ roads: [], weights: [], total: 0 }));
    for (const r of this.net.roads) {
      const [x0, y0, x1, y1] = r.box;
      const dx = Math.max(x0 - region.x, 0, region.x - x1);
      const dy = Math.max(y0 - region.y, 0, region.y - y1);
      const id = poolOf(r);
      if (Math.hypot(dx, dy) / r.perM > (id ? far : region.radiusM)) continue;
      // Time of day once per road: a measured flow has it already, everything else gets the national profile.
      let w = r.density * (r.length / 1000) * (r.oneway === 0 ? 2 : 1) * (r.timed ? 1 : demand);
      if (!id) w *= focusWeight(r, region);
      const pool = pools[id];
      pool.roads.push(r);
      pool.total += w;
      pool.weights.push(pool.total);
    }
    // Too many for the limit: the streets give way first, so measured and motorway traffic keeps its density.
    const fast = pools.reduce((sum, p, id) => sum + (id ? p.total : 0), 0);
    const total = pools[0].total + fast;
    const fastShare = fast > MAX_CARS ? MAX_CARS / fast : 1;
    const streetShare = pools[0].total > 0 ? Math.min(1, Math.max(0, MAX_CARS - fast) / pools[0].total) : 1;
    const target = Math.min(MAX_CARS, Math.round(total));
    // A jump to somewhere new: fill it all. Measured against the last target too, so a sudden rise in demand
    // (the clock jumped to rush hour) brings its cars in off screen instead of refilling the view.
    if (this.cars.length < Math.min(target, this.lastTarget) * 0.5) this.filled = false;
    this.lastTarget = target;
    const check = this.filled ? canSpawn : undefined;
    this.spots.clear();
    for (const c of this.cars) this.mark(c);
    // Fast and measured roads first: the room is theirs before the streets'.
    for (const id of [3, 4, 1, 2, 0]) {
      const { roads, weights, total: sum } = pools[id];
      const aim = Math.round(sum * (id ? fastShare : streetShare));
      let have = 0;
      for (const c of this.cars) if (poolOf(c.road) === id) have++;
      // Fed by gaps, a road's count settles a little to either side of its aim: only a clear surplus is thinned.
      const spare = isOpen(id) && check ? Math.ceil(aim * 0.2) : 0;
      if (this.filled && canSpawn && have > aim + spare) this.thin(have - aim - spare, id, canSpawn);
      if (isOpen(id) && check) {
        this.feed(roads, region, check, demand * fastShare, fastShare);
        continue;
      }
      let want = Math.min(aim - have, MAX_CARS - this.cars.length);
      const limit = want * 3 + 20; // some places are taken: give up rather than search for ever
      for (let tries = 0; want > 0 && tries < limit; tries++) {
        const pick = this.rng() * sum;
        let lo = 0;
        let hi = weights.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (weights[mid] < pick) lo = mid + 1;
          else hi = mid;
        }
        const road = roads[lo];
        // Into town on a fast road, only those on their way to the view: the others would never be seen.
        const at =
          id && check
            ? { s: this.rng() * road.length, dir: road.oneway || (this.rng() < 0.5 ? 1 : (-1 as const)), gap: (FEED_SPACING * 1000) / road.density, toward: region }
            : undefined;
        if (this.spawn(road, check, at)) want--;
      }
    }
    if (target > 0 && this.cars.length >= target * 0.9) this.filled = true;
    this.spots.clear();
    this.sort();
  }

  // Puts cars out of sight wherever a fast or measured road has a gap, heading for the view (one going away is
  // never seen).
  private feed(roads: Road[], toward: Region, offScreen: SpawnCheck, untimed: number, timed: number) {
    for (const road of roads) {
      const perKm = road.density * (road.timed ? timed : untimed);
      if (perKm <= 0) continue;
      // A counter already covers every lane in its direction. Use its full mean spacing.
      const spacing = road.timed ? 1 : road.cls === "motorway" && road.width >= 11 ? MOTORWAY_GAP : FEED_GAP;
      const gap = (spacing * 1000) / perKm;
      for (const dir of road.oneway === 0 ? ([1, -1] as const) : [road.oneway]) {
        for (let s = this.rng() * gap; s < road.length && this.cars.length < MAX_CARS; s += gap) this.spawn(road, offScreen, { s, dir, gap, toward });
      }
    }
  }

  // Cars are kept by place while maintain() runs, so a new one is not put on top of another, whichever road
  // piece each is on.
  private mark(car: Car) {
    pointAt(car.road, car.s, A);
    const cell = SPOT_M * this.gridScale;
    const k = Math.floor(A[0] / cell) * 4194304 + Math.floor(A[1] / cell);
    const list = this.spots.get(k);
    if (list) list.push(car);
    else this.spots.set(k, [car]);
  }

  // Is there a car within reach metres of this point that way `near` says is in the way?
  private crowded(road: Road, x: number, y: number, reach: number, near: (other: Car, dist: number) => boolean): boolean {
    const cell = SPOT_M * this.gridScale;
    const n = Math.ceil((reach * road.perM) / cell);
    // At night the gap on a quiet road can span thousands of empty cells.
    if ((2 * n + 1) ** 2 > this.cars.length) {
      for (const o of this.cars) {
        pointAt(o.road, o.s, B);
        const d = Math.hypot(B[0] - x, B[1] - y) / road.perM;
        if (d < reach && near(o, d)) return true;
      }
      return false;
    }
    const gx = Math.floor(x / cell);
    const gy = Math.floor(y / cell);
    for (let i = gx - n; i <= gx + n; i++)
      for (let k = gy - n; k <= gy + n; k++)
        for (const o of this.spots.get(i * 4194304 + k) ?? []) {
          pointAt(o.road, o.s, B);
          const d = Math.hypot(B[0] - x, B[1] - y) / road.perM;
          if (d < reach && near(o, d)) return true;
        }
    return false;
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

  // A new car on this road, at a random place and way, or at the one given. toward: only a car heading towards this
  // place will do, and none within gap metres of another going the same way.
  private spawn(road: Road, canSpawn?: SpawnCheck, at?: { s: number; dir: 1 | -1; gap: number; toward: Region }): Car | null {
    let dir: 1 | -1 = at?.dir ?? (road.oneway === 0 ? (this.rng() < 0.5 ? 1 : -1) : road.oneway);
    let lane: 1 | -1 = this.rng() < 0.5 ? 1 : -1;
    const s = at?.s ?? this.rng() * road.length;
    const r = this.rng();
    const p = pointAt(road, s, [0, 0]);
    if (canSpawn) {
      if (!canSpawn(p[0], p[1])) return null;
      // A new car on a two-way street well out from the middle sets off towards it.
      const focus = this.focus;
      if (!at && focus && road.oneway === 0 && Math.hypot(focus.x - p[0], focus.y - p[1]) > STEER_FROM_M * road.perM) {
        const q = pointAt(road, s + dir * 5, [0, 0]);
        if ((q[0] - p[0]) * (focus.x - p[0]) + (q[1] - p[1]) * (focus.y - p[1]) < 0) dir = (dir * -1) as 1 | -1;
      }
    }
    if (at) {
      const q = pointAt(road, s + dir * 5, [0, 0]);
      if ((q[0] - p[0]) * (at.toward.x - p[0]) + (q[1] - p[1]) * (at.toward.y - p[1]) < 0) return null;
    }
    const lines = routesFor(road, dir);
    const base = adjustKind(pickKind(road.cls, r), !!road.stops?.length || !!lines?.length, road.cls !== "service" && road.cls !== "minor", (r * 997) % 1);
    const kind = routeKind(base, lines, road.cls !== "service", !!this.routesFull?.(), (r * 7919) % 1);
    if (kind === "cyclist") lane = 1; // keeps to the left
    if (isEmergency(kind) && this.cars.filter((c) => isEmergency(c.kind)).length >= MAX_EMERGENCY) return null; // rare: a few at most
    const spec = VEHICLES[kind];
    const len = spec.length * (spec.lenVar[0] + this.rng() * (spec.lenVar[1] - spec.lenVar[0]));
    // Not on a stub joined to nothing that is too short to drive up and down: it could never move.
    if (road.length < len + 10 && !this.exits(road, 1).length && !this.exits(road, -1).length) return null;
    // Not in a junction: it has not asked for the box.
    for (const j of this.junctionMap().on(road)) if (Math.abs(j.s - s) < j.p.r + len / 2) return null;
    // Not on top of another car: in the same lane, or on the next piece of road, or across a corner.
    const key = laneKey(road, dir, lane);
    for (const o of this.cars) {
      if (o.key === key && Math.abs(o.s - s) < (len + o.len) / 2 + spec.minGap + 4) return null;
    }
    if (this.crowded(road, p[0], p[1], 14, (o, d) => o.road !== road && d < (len + o.len) / 2 + 1.5)) return null;
    // Ones fed in from out of sight come spaced as the road's density has them, or the whole shortfall would arrive
    // in one bunch.
    if (at) {
      pointAt(road, s + dir * 5, A);
      const hx = A[0] - p[0];
      const hy = A[1] - p[1];
      const sameWay = (o: Car) => {
        if (poolOf(o.road) === 0) return false;
        pointAt(o.road, o.s, A);
        pointAt(o.road, o.s + o.dir * 5, B);
        return (B[0] - A[0]) * hx + (B[1] - A[1]) * hy > 0.7 * Math.hypot(B[0] - A[0], B[1] - A[1]) * Math.hypot(hx, hy);
      };
      if (this.crowded(road, p[0], p[1], at.gap, sameWay)) return null;
    }
    const speedFactor = spec.speed[0] + this.rng() * (spec.speed[1] - spec.speed[0]);
    const car: Car = {
      id: this.nextId++,
      road,
      s,
      dir,
      v: roadSpeed(road, kind) * speedFactor * (at ? 0.95 : 0.6),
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
    this.mark(car);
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
  private exits(road: Road, dir: 1 | -1, at?: number): Turn[] {
    const end = at ?? (dir === 1 ? road.cum.length - 1 : 0);
    const prev = end - dir;
    let hx = road.xs[end] - road.xs[prev];
    let hy = road.ys[end] - road.ys[prev];
    const hl = Math.hypot(hx, hy) || 1;
    hx /= hl;
    hy /= hl;
    const out: Turn[] = [];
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
        out.push({ road: r, i: ref.i, dir: d, dot, ox, oy });
      }
    }
    return out;
  }

  // A road that, driven this way, ends with no road on: a vehicle there can only pull up, then turn round or leave.
  private deadEnd(road: Road, dir: 1 | -1): boolean {
    const k = road.n * 2 + (dir === 1 ? 0 : 1);
    let v = this.noWayOut.get(k);
    if (v === undefined) {
      v = this.exits(road, dir).length === 0;
      this.noWayOut.set(k, v);
    }
    return v;
  }

  private choose(car: Car): Next | null {
    return this.chooseFrom(car, car.road, car.s, car.dir, car.lane);
  }

  // The road the car will take off the end it is heading for, having got to s on this road: most likely the one that
  // carries on straightest, hardly ever one that leads nowhere, and away from the middle of the view a street car
  // leans back towards it.
  private chooseFrom(car: Car, from: Road, s: number, dir: 1 | -1, fromLane: 1 | -1): Next | null {
    if (this.busRoutes && car.bus?.route) {
      const exits = (road: Road, dir: 1 | -1, at?: number) => this.exits(road, dir, at);
      const turn = routeTurn(this.busRoutes, car.bus.route, from, s, dir, this.junctionsOn(from), exits);
      if (turn) return { ...turn, lane: fromLane };
    }
    let towardX = 0;
    let towardY = 0;
    let lean = 0;
    const focus = this.focus;
    if (focus && !poolOf(from)) {
      const end = dir === 1 ? from.xs.length - 1 : 0;
      towardX = focus.x - from.xs[end];
      towardY = focus.y - from.ys[end];
      const d = Math.hypot(towardX, towardY);
      lean = d > 0 ? STEER * smooth(STEER_FROM_M, STEER_TO_M, d / from.perM) : 0;
      if (lean) {
        towardX /= d;
        towardY /= d;
      }
    }
    const options: Next[] = [];
    const weights: number[] = [];
    let sum = 0;
    for (const e of this.exits(from, dir)) {
      let lane = fromLane;
      if (e.road.oneway !== 0 && e.road.width >= 11 && car.kind !== "cyclist" && this.rng() < 0.2) lane = (lane * -1) as 1 | -1;
      options.push({ road: e.road, i: e.i, dir: e.dir, lane, dot: e.dot });
      // Round a roundabout, each way off is as likely as carrying on, or it fills with vehicles going round and round.
      const straight = from.ring ? (e.road === from ? 1 : 2) : (e.dot + 1) ** 3 + 0.02;
      let w = straight * (car.bus ? roadWeight(e.road.stops, car.bus.route) : 1);
      if (this.deadEnd(e.road, e.dir)) w *= e.road.oneway !== 0 ? DEAD_END_WEIGHT : stubWeight(e.road.length);
      if (lean) w *= Math.exp(lean * (e.ox * towardX + e.oy * towardY));
      sum += w;
      weights.push(sum);
    }
    if (!options.length) return null;
    const pick = this.rng() * sum;
    for (let k = 0; k < options.length; k++) if (pick <= weights[k]) return options[k];
    return options[options.length - 1];
  }

  // The turn after turn n, chosen when first needed.
  private after(car: Car, n: Next): Next | null {
    if (n.then === undefined) n.then = this.chooseFrom(car, n.road, n.road.cum[n.i], n.dir, n.lane);
    return n.then;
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

  // Follow the planned turns across short road pieces. Only assume straight on beyond the last
  // known turn, or a queue on a road the car will never enter can hold it inside a junction.
  private beyond(car: Car, n: Next, remaining: number): { car: Car; gap: number } | null {
    let leg = n;
    let dist = remaining;
    for (let hops = 0; hops < 4; hops++) {
      const { road, dir, i, then } = leg;
      const end = then?.at ?? (dir === 1 ? road.cum.length - 1 : 0);
      dist += (road.cum[end] - road.cum[i]) * dir;
      if (dist >= SEE_AHEAD_M || then === null) break;
      if (then) leg = then;
      else {
        const on = this.straightOn(road, dir);
        if (!on) break;
        leg = { ...on, lane: leg.lane };
      }
      const entry = leg.road.cum[leg.i] * leg.dir;
      const lead = this.rearmostAhead(laneKey(leg.road, leg.dir, leg.lane), entry, car);
      if (lead && (leg.then?.at === undefined || lead.prog <= leg.road.cum[leg.then.at] * leg.dir))
        return { car: lead, gap: dist + (lead.prog - entry) - (lead.len + car.len) / 2 };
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
  private junctionLeader(car: Car, remaining: number, inBox: boolean): { gap: number; v: number } | null {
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
    // Traffic already on that road, coming up to where this car joins it. It waits at the edge of the junction,
    // clear of the road it is joining, unless it is already past that.
    const end = car.dir === 1 ? car.road.cum.length - 1 : 0;
    const at = this.junctionMap().on(car.road);
    const last = at[car.dir === 1 ? at.length - 1 : 0];
    let back = remaining - car.len / 2 - (last?.i === end ? last.p.r : 0); // from its front to where it waits
    if (back < -1) back = remaining - car.len / 2;
    const committed = inBox || back < (car.v * car.v) / (2 * spec.decel) + (car.v > 1 ? 0.6 : 0.3);
    if (!committed) {
      const entry = n.road.cum[n.i] * n.dir;
      const c = this.frontmostBehind(laneKey(n.road, n.dir, n.lane), entry, car);
      const giveWayS = car.wait > MAX_WAIT_S ? 0.8 : GIVE_WAY_S; // after a long wait, take a smaller gap
      // After a long wait, a car crawling in a jam short of the junction lets this one in, as drivers do, if it
      // has the room to stop.
      const letIn = car.wait > MAX_WAIT_S && !!c && c.v < 3 && entry - c.prog - c.len / 2 > 0.5 + (c.v * c.v) / (2 * VEHICLES[c.kind].decel);
      if (c && !letIn && entry - c.prog - c.len / 2 < c.v * giveWayS + 4) {
        const line = back + spec.minGap - 0.5;
        if (line < gap) {
          gap = line;
          v = 0;
        }
      }
    }
    return gap === Infinity ? null : { gap, v };
  }

  private junctionMap(): JunctionMap {
    return (this.boxes ??= new JunctionMap(this.net));
  }

  // The inner vertices of a road where other roads meet it.
  private junctionsOn(road: Road): number[] {
    let list = this.roadJunctions.get(road.n);
    if (!list) {
      list = [];
      for (const j of this.junctionMap().on(road)) if (j.i > 0 && j.i < road.cum.length - 1) list.push(j.i);
      this.roadJunctions.set(road.n, list);
    }
    return list;
  }

  private startWalk(car: Car): Walk {
    if (car.next === undefined) car.next = this.choose(car);
    return { road: car.road, dir: car.dir, lane: car.lane, from: car.s * car.dir, base: 0, turn: car.next, via: null, trail: [car.road] };
  }

  // The next junction on the way, no more than `reach` metres ahead of the car's middle. Turns not yet chosen are
  // chosen as the walk gets to them.
  private walkOn(car: Car, w: Walk, reach: number): Visit | null {
    for (let hops = 0; hops < 8; hops++) {
      const { road, dir } = w;
      const at = w.turn?.at;
      const end = at !== undefined ? road.cum[at] * dir : dir === 1 ? road.length : 0;
      const list = this.junctionMap().on(road);
      let found: RoadJunction | null = null;
      for (let k = 0; k < list.length; k++) {
        const j = list[dir === 1 ? k : list.length - 1 - k];
        const prog = j.s * dir;
        if (prog > w.from && prog <= end + 1e-6) {
          found = j;
          break;
        }
      }
      const dist = w.base + (found ? found.s * dir : end) - w.from;
      if (dist > reach) return null;
      const atEnd = !found || found.s * dir >= end - 1e-6;
      if (atEnd && w.turn === undefined) w.turn = this.after(car, w.via!);
      const turn = atEnd ? (w.turn ?? null) : null;
      const visit = found ? { j: found, road, dir, lane: w.lane, dist, leg: w.trail.length - 1, turn } : null;
      if (!atEnd) {
        w.from = found!.s * dir;
        w.base = dist;
        return visit;
      }
      if (turn) {
        w.road = turn.road;
        w.dir = turn.dir;
        w.lane = turn.lane;
        w.from = turn.road.cum[turn.i] * turn.dir;
        w.base = dist;
        w.via = turn;
        w.turn = turn.then;
        w.trail.push(turn.road);
      } else if (!visit) return null;
      else w.from = end + 1; // a dead end: nothing more along this road
      if (visit) return visit;
    }
    return null;
  }

  // The car's way through the box that the junction `first` belongs to: every junction of that box it passes, taken
  // together, in its lane. w is the walk that found `first`, just past it.
  private boxPath(car: Car, first: Visit, w: Walk): BoxPath {
    const { box } = first.j.p;
    const width = VEHICLES[car.kind].width;
    const pts: number[] = [];
    let last = first;
    for (let v: Visit | null = first; v && v.j.p.box === box; v = this.walkOn(car, w, first.dist + 60)) {
      last = v;
      const { road, dir, turn } = v;
      const { i } = v.j;
      const r = v.j.p.r;
      const perM = road.perM;
      const px = (road.xs[i] - box.x) / perM;
      const py = (road.ys[i] - box.y) / perM;
      let hx = road.xs[i] - road.xs[i - dir];
      let hy = road.ys[i] - road.ys[i - dir];
      let l = Math.hypot(hx, hy) || 1;
      hx /= l;
      hy /= l;
      const off = v.leg === 0 ? car.offset : laneOffset(road, v.lane, width);
      let ox = hx;
      let oy = hy;
      let offOut = off;
      if (turn) {
        ox = turn.road.xs[turn.i + turn.dir] - turn.road.xs[turn.i];
        oy = turn.road.ys[turn.i + turn.dir] - turn.road.ys[turn.i];
        offOut = laneOffset(turn.road, turn.lane, width);
      } else if (i + dir >= 0 && i + dir < road.cum.length) {
        ox = road.xs[i + dir] - road.xs[i];
        oy = road.ys[i + dir] - road.ys[i];
      }
      l = Math.hypot(ox, oy) || 1;
      ox /= l;
      oy /= l;
      // Left of a heading (fx, fy), in x-east, y-south space, is (fy, -fx).
      pts.push(px - hx * r + hy * off, py - hy * r - hx * off);
      pts.push(px + (hy * off + oy * offOut) / 2, py + (-hx * off - ox * offOut) / 2);
      pts.push(px + ox * r + oy * offOut, py + oy * r - ox * offOut);
    }
    const turn = last.turn;
    const outRoad = turn ? turn.road : last.road;
    const outDir = turn ? turn.dir : last.dir;
    const vertex = turn ? turn.i : last.j.i;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let k = 0; k < pts.length; k += 2) {
      x0 = Math.min(x0, pts[k]);
      x1 = Math.max(x1, pts[k]);
      y0 = Math.min(y0, pts[k + 1]);
      y1 = Math.max(y1, pts[k + 1]);
    }
    return {
      key: box.id,
      inKey: laneKey(first.road, first.dir, first.lane),
      outKey: laneKey(outRoad, outDir, turn ? turn.lane : last.lane),
      zip: box.fast || last.leg === 0,
      pts,
      x0,
      y0,
      x1,
      y1,
      w: width,
      roads: w.trail.slice(0, last.leg + (turn ? 2 : 1)),
      inRoad: first.road,
      inProg: first.road.cum[first.j.i] * first.dir - first.j.p.r,
      outRoad,
      outProg: outRoad.cum[vertex] * outDir + last.j.p.r,
    };
  }

  // Does a way it has planned through a box still hold: is it still on it, going the same way on?
  private onPath(car: Car, b: BoxPath): boolean {
    const at = b.roads.indexOf(car.road);
    if (at < 0) return false;
    let next = car.next;
    for (let k = at + 1; k < b.roads.length; k++) {
      if (!next || next.road !== b.roads[k]) return next === undefined;
      next = next.then;
    }
    return true;
  }

  // How far the car has to go, middle to middle, to be at the far side of a box it has planned.
  private toOut(car: Car, b: BoxPath): number {
    let dist = 0;
    let road = car.road;
    let dir = car.dir;
    let from = car.s * dir;
    let next = car.next;
    for (let k = b.roads.indexOf(car.road) + 1; k < b.roads.length && next; k++) {
      const end = next.at !== undefined ? road.cum[next.at] * dir : dir === 1 ? road.length : 0;
      dist += end - from;
      road = next.road;
      dir = next.dir;
      from = road.cum[next.i] * dir;
      next = next.then;
    }
    return dist + b.outProg - from;
  }

  // Drops the boxes a car is clear of: its back is past the box on the road out, or it has gone another way.
  private releaseBoxes(car: Car) {
    if (!car.boxes) return;
    car.boxes = car.boxes.filter(
      (b) => this.onPath(car, b) && !(car.road === b.outRoad && b.roads.indexOf(car.road) === b.roads.length - 1 && car.s * car.dir - car.len / 2 >= b.outProg),
    );
    if (!car.boxes.length) car.boxes = undefined;
  }

  // Is there somewhere to go beyond the box: no queue on the way out so near that it would stand in the box? The
  // vehicles still moving between here and there each need their place too. So does anything between here and the
  // stop line of the next box, which may hold them there.
  private roomBeyond(car: Car, path: BoxPath, exit: number, held: Map<number, { car: Car; path: BoxPath }[]>): boolean {
    const spec = VEHICLES[car.kind];
    let need = car.len + spec.minGap;
    // The stop line of the next box on the way, if it is near the far side of this one.
    const w = this.startWalk(car);
    let beyond: Visit | null;
    do beyond = this.walkOn(car, w, exit + need + LINE_LOOK_M);
    while (beyond && (beyond.dist <= exit || beyond.j.p.box.id === path.key));
    const line = beyond ? beyond.dist - beyond.j.p.r : Infinity;
    const nextKey = beyond?.j.p.box.id;
    let atLine = 0; // road the vehicles ahead would take up if held there
    const fits = () => {
      if (!beyond || line - exit >= need + atLine) return true;
      if (atLine > 0) return false;
      // Nobody else to be held there, only this one: it may go on unless the next box is taken or its light is against it.
      return !held.get(nextKey!)?.some((h) => h.car !== car && h.path.inKey !== laneKey(beyond.road, beyond.dir, beyond.lane)) && !this.control.stops(beyond.road, beyond.dir, beyond.j.i);
    };
    let road = car.road;
    let dir = car.dir;
    let lane = car.lane;
    let from = car.prog;
    let base = 0; // from the car's middle to `from`
    let next = car.next;
    let via: Next | null = null;
    for (let hops = 0; hops < 8; hops++) {
      const key = laneKey(road, dir, lane);
      const start = this.runs.get(key);
      if (start !== undefined) {
        let i = start;
        while (i < this.cars.length && this.cars[i].key === key && this.cars[i].prog >= from) i++;
        for (i--; i >= start; i--) {
          const c = this.cars[i];
          if (c === car) continue;
          const back = base + c.prog - from - c.len / 2;
          if (back > exit + need) return fits();
          if (back < line && !c.boxes?.some((b) => b.key === nextKey)) atLine += c.len + spec.minGap;
          if (c.v < JAM_V) return back >= exit + need && fits();
          need += c.len + spec.minGap;
        }
      }
      const at = next?.at;
      const end = at !== undefined ? road.cum[at] * dir : dir === 1 ? road.length : 0;
      base += end - from;
      if (base > exit + need) return fits();
      if (next === undefined) next = this.after(car, via!);
      if (!next) return fits();
      via = next;
      road = next.road;
      dir = next.dir;
      lane = next.lane;
      from = road.cum[next.i] * dir;
      next = next.then;
    }
    return fits();
  }

  // The way a main road car will take through a box, for one giving way to it.
  private priorityPath(car: Car, key: number): BoxPath | null {
    const had = car.boxes?.find((b) => b.key === key);
    if (had) return had;
    if (car.next === undefined) return null;
    const w = this.startWalk(car);
    for (let k = 0; k < 6; k++) {
      const v = this.walkOn(car, w, 150);
      if (!v) break;
      if (v.j.p.box.id === key) return this.boxPath(car, v, w);
    }
    return null;
  }

  // How far ahead the car must stop for a junction box it may not enter yet (as a gap to a stopped vehicle at
  // the line), or null if it may go on. Reserves the box when it can. blocked: how far off (the same way) anything
  // else is that will stop it.
  private boxGap(car: Car, ahead: Car | null, held: Map<number, { car: Car; path: BoxPath }[]>, dt: number, blocked: number): number | null {
    const spec = VEHICLES[car.kind];
    const v = car.v;
    const reach = (v * v) / (2 * spec.decel) + v * 0.5 + 3;
    // Lights and signs are seen from further than the box is asked for.
    const see = Math.max(reach, (v * v) / 5 + v * 4 + 8) + car.len / 2 + 12;
    const w = this.startWalk(car);
    let j = this.walkOn(car, w, see);
    // Past the ones it is already in: the next is what matters.
    while (j && car.boxes?.some((b) => b.key === j!.j.p.box.id && entered(car, b))) j = this.walkOn(car, w, see);
    if (!j) {
      car.waiting = undefined;
      return null;
    }
    const key = j.j.p.box.id;
    const line = j.dist - car.len / 2 - j.j.p.r; // from its front to the line
    // Lights and signs: a stop at the line, or (give way) a duty to wait for main road traffic below.
    // Those already on a roundabout do not stop for a light on it: they would lock it.
    const duty = j.road.ring ? DUTY_NONE : this.control.duty(car, j.road, j.dir, j.j.i, j.turn !== null, j.j.p.r, line, dt, spec.hardBrake, key);
    const stop = line + spec.minGap - 0.3;
    if (duty === DUTY_STOP) {
      // Held back: whatever turn it had reserved is given up, so the others can use the box meanwhile.
      if (car.boxes) {
        car.boxes = car.boxes.filter((b) => b.key !== key);
        if (!car.boxes.length) car.boxes = undefined;
      }
      const list = held.get(key);
      const at = list ? list.findIndex((h) => h.car === car) : -1;
      if (list && at >= 0) list.splice(at, 1);
      car.waiting = undefined;
      return stop;
    }
    if (line > reach) {
      car.waiting = undefined;
      return null;
    }
    if (car.boxes?.some((b) => b.key === key)) return null; // already has it
    // Behind a vehicle in its lane that has not got this box yet: that one asks first.
    const inFront = ahead && (j.leg > 0 || (ahead.s - j.road.cum[j.j.i]) * j.dir < 0);
    if (inFront && !ahead.boxes?.some((b) => b.key === key)) {
      car.waiting = undefined;
      return null;
    }
    const path = car.waiting?.key === key && this.onPath(car, car.waiting) ? car.waiting : this.boxPath(car, j, w);
    // Already over the line without ever asking (it was placed there, or the roads changed under it): it is in.
    let go = line < 0 && car.waiting === undefined;
    if (!go) {
      const exit = this.toOut(car, path);
      // Something on the far side will stop it before it is clear.
      if (blocked - spec.minGap < exit + car.len / 2) {
        car.waiting = undefined;
        return stop;
      }
      // Not into a jam on the road out: it would sit in the box and block it. After a long wait it goes in all the
      // same if it is in nobody's way: round a one-way loop the jam ahead can be this car's own queue, and then
      // nothing on the loop moves until it takes up what room there is.
      if (!this.roomBeyond(car, path, exit, held) && ((car.jamWait ?? 0) < JAM_PATIENCE_S || this.boxWaiting.get(key)?.some((o) => o !== car && o.waiting && conflict(path, o.waiting)))) {
        car.jamWait = (car.jamWait ?? 0) + dt;
        car.waiting = undefined;
        return stop;
      }
      go = true;
      // Into one lane from two roads they zip-merge, unless the one holding the box has stopped in it.
      const crossing =
        held.get(key)?.filter((h) => h.car !== car && (conflict(path, h.path) || (h.car.v < 0.5 && h.path.outKey === path.outKey && h.path.inKey !== path.inKey))) ?? [];
      if (crossing.length) go = false;
      // A car giving way waits while a main road car that would cross it is coming up (until it has waited long).
      if (go && duty === DUTY_YIELD && (car.boxWait ?? 0) < MAX_WAIT_S) {
        for (const a of this.control.priorityCars(key)) {
          if (a.car === car) continue;
          const ap = this.priorityPath(a.car, key);
          if (ap && conflict(path, ap)) {
            go = false;
            break;
          }
        }
      }
      // A vehicle that has waited a while goes before newer arrivals that would cross it.
      if (go)
        for (const o of this.boxWaiting.get(key) ?? [])
          if (o !== car && (o.boxWait ?? 0) > BOX_PATIENCE_S && (o.boxWait ?? 0) > (car.boxWait ?? 0) && o.waiting && conflict(path, o.waiting)) go = false;
      if (!go && (car.boxWait ?? 0) > BOX_FORCE_S) {
        // Those that hold it but are not in it yet ask again. It still does not drive into one that is (see guardGap).
        for (const h of crossing) {
          if (entered(h.car, h.path)) continue;
          h.car.boxes = h.car.boxes?.filter((b) => b.key !== key);
          const list = held.get(key)!;
          list.splice(list.indexOf(h), 1);
        }
        go = true;
      }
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
    return stop;
  }

  private bodies = new Map<number, Car[]>(); // cars by where they are, this step

  // Where every vehicle's body is now.
  private placeBodies() {
    const bodies = this.bodies;
    for (const list of bodies.values()) list.length = 0;
    if (bodies.size > 4000) bodies.clear();
    for (const car of this.cars) {
      const { road } = car;
      pointAt(road, car.s - 1, A);
      pointAt(road, car.s + 1, B);
      const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
      const fx = ((B[0] - A[0]) / l) * car.dir;
      const fy = ((B[1] - A[1]) / l) * car.dir;
      pointAt(road, car.s, A);
      car.px = A[0] + fy * car.offset * road.perM;
      car.py = A[1] - fx * car.offset * road.perM;
      car.pfx = fx;
      car.pfy = fy;
      const k = bodyCell(car.px, car.py, this.gridScale);
      const list = bodies.get(k);
      if (list) list.push(car);
      else bodies.set(k, [car]);
    }
  }

  // How far the car may go before its front meets the body of a vehicle that is not in its own queue: a gap to a
  // stopped vehicle there, or null. Looks just past its front, along the way it will drive.
  private guardGap(car: Car, dt: number): number | null {
    const spec = VEHICLES[car.kind];
    const halfW = spec.width / 2;
    const perM = car.road.perM;
    const look = car.len / 2 + 0.6 + (car.v * car.v) / (2 * spec.decel);
    pathPose(car, look, PROBE);
    const x = PROBE.x;
    const y = PROBE.y;
    const reach = (GUARD_CELL_M / 2) * perM;
    const cell = GUARD_CELL_M * this.gridScale;
    for (let i = Math.floor((x - reach) / cell); i <= Math.floor((x + reach) / cell); i++)
      for (let k = Math.floor((y - reach) / cell); k <= Math.floor((y + reach) / cell); k++)
        for (const o of this.bodies.get(i * 4194304 + k) ?? []) {
          if (o === car || o.key === car.key || o.road.bridge !== car.road.bridge) continue;
          // Only what is ahead of it.
          if ((o.px! - car.px!) * car.pfx! + (o.py! - car.py!) * car.pfy! <= 0) continue;
          const dx = (x - o.px!) / perM;
          const dy = (y - o.py!) / perM;
          const alongO = dx * o.pfx! + dy * o.pfy!;
          const across = dy * o.pfx! - dx * o.pfy!;
          // The probe is as wide as this vehicle: the other's body grown by that.
          const cos = Math.abs(PROBE.fx * o.pfx! + PROBE.fy * o.pfy!);
          const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
          if (Math.abs(alongO) > o.len / 2 + halfW * sin - 0.2) continue;
          if (Math.abs(across) > VEHICLES[o.kind].width / 2 + halfW * cos - 0.3) continue;
          if (o.inPath === car && car.id < o.id) continue; // each in the other's way: this one goes
          if (car.inPath !== o) car.inPathFor = 0;
          car.inPath = o;
          if ((car.inPathFor ?? 0) > GUARD_PATIENCE_S) return null;
          if (car.v < 0.5) car.inPathFor = (car.inPathFor ?? 0) + dt;
          return spec.minGap - 0.3;
        }
    car.inPath = undefined;
    // Clear again: the patience is for this one hold-up.
    car.inPathFor = 0;
    return null;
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
    this.placeBodies();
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
      let joinGap = Infinity; // and where it must wait to join that road
      let blocked = Infinity; // anything else that will stop it, for the junction boxes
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
        if (lead && n.then?.at !== undefined && lead.prog > n.road.cum[n.then.at] * n.dir) lead = null;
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
        // Once moving through a junction box it is committed: stopping for traffic on that road now would block it.
        const j = this.junctionLeader(car, remaining, car.v > 1 && !!car.boxes?.some((b) => entered(car, b)));
        if (j && j.gap < gap) {
          gap = j.gap;
          leadV = j.v;
        }
        if (j && j.v < JAM_V) joinGap = j.gap; // a line to wait at; a vehicle moving off ahead is no block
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
        blocked = g;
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
        blocked = Math.min(blocked, crossing);
        if (crossing < gap) {
          gap = crossing;
          leadV = 0;
        }
      }
      if (this.trams) {
        const tram = this.trams.gapFor(car);
        blocked = Math.min(blocked, tram);
        if (tram < gap) {
          gap = tram;
          leadV = 0;
        }
      }
      car.held = false;
      if (car.leaving === undefined) {
        const box = this.boxGap(car, ahead, held, dt, Math.min(blocked, joinGap));
        car.held = box !== null;
        if (box !== null && box < gap) {
          gap = box;
          leadV = 0;
        }
      }
      if (car.v < GUARD_V && car.leaving === undefined && !car.around) {
        const body = this.guardGap(car, dt);
        if (body !== null && body < gap) {
          gap = body;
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
      // Stopped short of a box it holds (behind a queue, say): it gives it up rather than shut the others out.
      if (car.boxes && car.v < 0.3 && car.v <= v0Speed) {
        const kept = car.boxes.filter((b) => entered(car, b));
        car.boxes = kept.length ? kept : undefined;
      }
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
          // A stub with no way on from either end: turning round on it would go on for ever, with a queue behind.
          else if (car.road.length < car.len + 10 && this.deadEnd(car.road, (car.dir * -1) as 1 | -1)) car.leaving = LEAVE_S;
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
      car.next = next.then !== undefined ? next.then : this.choose(car);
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
