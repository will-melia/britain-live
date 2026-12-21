// What makes a simulated bus a bus: it picks roads that have bus stops, pulls in at the stops it passes, waits a
// while, and pulls out again. Pure code; trafficSim.ts calls these from a few places.
//
// A stop is served by a bus coming up to it with probability SERVE_P (some stops have nobody waiting and nobody
// getting off). The bus brakes as for a stopped vehicle just past the post, eases over to the kerb, waits
// DWELL_MIN_S to DWELL_MAX_S, then goes. Traffic behind it queues as it would behind any stopped vehicle. A bus
// that cannot get to its stop (stuck in a queue) gives up after GIVE_UP_S, so nothing waits on it for ever.

import type { RoadStop } from "./busStops.ts";
import type { VehicleKind } from "./trafficSim.ts";

export const SERVE_P = 0.8;
export const DWELL_MIN_S = 10;
export const DWELL_MAX_S = 30;
const APPROACH_M = 110; // a bus starts to plan for a stop this far from it
const PULL_START_M = 40; // and eases to the kerb this far from it
const GIVE_UP_S = 60;
const STOP_PAST_M = 1; // the front stops this far beyond the post
const HERE_M = 1.6; // within this of where it should stop, and stopped, it has arrived
const SAME_STOP_M = 5; // posts this close along a road are one stop: served at one, a bus does not go on to the other
const KERB_CLEAR_M = 0.25;
const JUNCTION_CLEAR_M = 16; // a stop this close to a junction on its road is not used: the bus would block it
const ROUTE_STOP_BONUS = 6; // how much likelier a bus is to turn onto a road with stops (or its own route's)

export type BusState = {
  route?: string; // the route number it runs, when the feed has one
  dwell: number; // seconds left standing at a stop (0: not at one)
  target: number; // the stop it is coming up to (RoadStop.id), 0 for none
  serve: boolean; // whether it will stop there
  side: 1 | -1; // which side of its way the target is: 1 left, -1 right (one-way roads only)
  done: number; // the stop it served (or passed) last: not asked again
  wait: number; // seconds spent coming up to the target
  pull: number; // metres it is eased over towards the kerb
};

export const newBus = (route?: string): BusState => ({ dwell: 0, target: 0, serve: false, side: 1, done: 0, wait: 0, pull: 0, route });

// The slice of a vehicle this needs, so it works on a Car without importing trafficSim.
export type BusCar = {
  id: number;
  s: number;
  dir: 1 | -1;
  v: number;
  len: number;
  lane: 1 | -1;
  road: { stops?: RoadStop[]; width: number; oneway: 0 | 1 | -1 };
  bus?: BusState;
};

export type StopPlan = {
  gap: number; // to a standing "vehicle" just past the post: brake for it as for any stopped one
  arrived: boolean; // at the post and standing: start the wait
  near: boolean; // close enough to ease over to the kerb
};

// The stop a bus is coming up to on its road, or null. rng gives the serve/skip choice and the wait.
// ok(stop, side) says whether the stop may be used (no junction right by it, and the bus can get to its side).
export function planStop(car: BusCar, minGap: number, dt: number, rng: () => number, ok: (stop: RoadStop, side: 1 | -1) => boolean): StopPlan | null {
  const b = car.bus;
  const stops = car.road.stops;
  if (!b || !stops) {
    if (b) b.target = 0;
    return null;
  }
  const front = car.s + (car.dir * car.len) / 2;
  let next: RoadStop | null = null;
  let toPole = 0;
  const served = b.done ? stops.find((st) => st.id === b.done) : undefined;
  for (const st of stops) {
    if (st.dir !== car.dir || st.id === b.done) continue;
    if (served && served.dir === st.dir && Math.abs(st.s - served.s) < SAME_STOP_M) continue;
    const d = (st.s - front) * car.dir; // from its front to the post
    if (d < -STOP_PAST_M - HERE_M) continue; // already past it
    if (d > APPROACH_M) continue;
    if (!next || d < toPole) {
      next = st;
      toPole = d;
    }
  }
  if (!next) {
    b.target = 0;
    b.pull = 0;
    return null;
  }
  if (b.target !== next.id) {
    b.target = next.id;
    b.wait = 0;
    // A one-way street has stops on either pavement; on a two-way road a bus's stops are on its left.
    b.side = car.road.oneway === 0 || next.side * car.dir === 1 ? 1 : -1;
    b.serve = rng() < SERVE_P && ok(next, b.side);
    if (!b.serve) b.done = next.id;
  }
  if (!b.serve) {
    b.pull = 0;
    return null;
  }
  b.wait += dt;
  if (b.wait > GIVE_UP_S) {
    b.done = next.id;
    b.serve = false;
    b.pull = 0;
    return null;
  }
  const rest = toPole - STOP_PAST_M; // how far its front still has to go
  const gap = rest + minGap;
  const arrived = rest < HERE_M && car.v < 0.5;
  return { gap, arrived, near: toPole < PULL_START_M };
}

// Begins the wait at the stop it has reached.
export function startDwell(b: BusState, rng: () => number) {
  b.dwell = DWELL_MIN_S + rng() * (DWELL_MAX_S - DWELL_MIN_S);
}

// Ends it: the bus is done with this stop and pulls out.
export function endDwell(b: BusState) {
  b.dwell = 0;
  b.done = b.target;
  b.serve = false;
  b.pull = 0;
}

// How far over to the kerb (extra metres of lane offset) a bus of this width goes at a stop, given the offset
// it drives at, on a road this wide, towards the kerb on that side. Never across from the other lane.
export function kerbPull(road: { width: number }, base: number, width: number, side: 1 | -1 = 1): number {
  if (base * side < 0) return 0;
  const kerb = road.width / 2 - width / 2 - KERB_CLEAR_M;
  return side * Math.max(0, Math.min(2.5, kerb - base * side));
}

// Starts easing to the kerb once the bus is near enough its stop; the caller adds b.pull to the lane offset.
export function updatePull(car: BusCar, base: number, width: number, near: boolean) {
  const b = car.bus;
  if (!b) return;
  b.pull = b.serve && (near || b.dwell > 0) ? kerbPull(car.road, base, width, b.side) : 0;
}

// How much likelier a bus is to take a road with bus stops (or its own route's) than one without.
export function roadWeight(stops: RoadStop[] | undefined, route?: string): number {
  if (!stops?.length) return 1;
  if (route && stops.some((s) => s.lines?.includes(route))) return ROUTE_STOP_BONUS * 2;
  return ROUTE_STOP_BONUS;
}

// The kind of vehicle to spawn once the class mix has picked one. A bus on a road with no bus stops is mostly
// something else (buses keep to roads with stops), and a road with stops sees a few more buses than its class
// alone calls for. r is a random number in [0, 1).
const BUS_ON_STOP_ROAD_P = 0.07;
export function adjustKind(kind: VehicleKind, hasStops: boolean, roadAllowsBus: boolean, r: number): VehicleKind {
  if (kind === "bus") return !hasStops && r < 0.85 ? "hatchback" : kind;
  if (hasStops && roadAllowsBus && (kind === "hatchback" || kind === "saloon") && r < BUS_ON_STOP_ROAD_P) return "bus";
  return kind;
}

export { JUNCTION_CLEAR_M };
