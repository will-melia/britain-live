// Traffic behind a bus standing at a stop may go round it. Pure code; trafficSim.ts calls these.
//
// On a wide one-way road it changes to the other lane. Otherwise it swings out past the bus, and if that takes it
// into the oncoming lane it only starts when nothing is coming for long enough; oncoming vehicles also stop for one
// already out. Else it waits. No overlaps: it stays behind the bus until it is clear to the side. No deadlock: it
// only starts with room to get past and back in (the bus holds till then, and nothing it waits for waits on it).

import type { Car } from "./trafficSim.ts";

export type Around = {
  bus: Car;
  line: number | null; // the lane offset it swings out to; null when it changed lane instead
  encroaches: boolean; // that line is in the oncoming lane
  past: boolean; // its tail is clear of the bus: easing back in
  t: number; // seconds since it started
};

export const STAND_BACK_M = 3.5; // traffic stops this much further behind a standing bus, to leave room to pull out
export const PASS_SPEED = 6; // m/s
const START_WITHIN_M = 25; // decides once this close
const SIDE_GAP_M = 0.35; // between it and the bus
const END_ROOM_M = 12; // to get back in before the road ends or it turns off
const GIVE_UP_S = 30; // still behind the bus after this: try again from the start

export type PassContext = {
  cars: Car[];
  width: (car: Car) => number;
  accel: number;
  junctionsAt: number[]; // metres along the road of the junctions on it
  clearAhead: number; // metres it could drive before a crossing stops it
  takeOtherLane: () => boolean; // wide one-way roads: move to the other lane if it is free
};

const toLeave = (car: Car) => {
  const at = car.next?.at;
  return ((at !== undefined ? car.road.cum[at] : car.dir === 1 ? car.road.length : 0) - car.s) * car.dir;
};

// Far enough to the side of the bus to go by it.
export const beside = (car: Car, bus: Car, width: (c: Car) => number) => Math.abs(car.offset - bus.offset) >= (width(car) + width(bus)) / 2 + 0.2;

// Whether this car may start round the bus standing ahead of it in its lane, and how.
export function planPass(car: Car, bus: Car, ctx: PassContext): Around | null {
  const b = bus.bus;
  if (!b || b.dwell <= 1 || car.bus || car.leaving !== undefined || car.around) return null;
  const { road, dir } = car;
  if (bus.road !== road || bus.dir !== dir) return null;
  const gap = (bus.s - car.s) * dir - (bus.len + car.len) / 2;
  if (gap > START_WITHIN_M || gap < 0) return null;
  const from = car.s * dir;
  const to = bus.s * dir + (bus.len + car.len) / 2 + 1.5; // where its middle is once past
  // Room to get back in: before the road ends or it turns off, and no junction on the way.
  if (from + toLeave(car) - to < END_ROOM_M + car.len / 2) return null;
  for (const s of ctx.junctionsAt) if (s * dir > from - car.len / 2 && s * dir < to + car.len / 2 + 4) return null;
  if (ctx.clearAhead < to - from + car.len / 2) return null;
  for (const c of ctx.cars) {
    if (c === car || c === bus) continue;
    if (c.around && c.around.bus === bus && !c.around.past) return null; // one at a time
    if (c.road !== road || c.dir !== dir || c.lane !== car.lane) continue;
    // Room in the lane beyond the bus to come back to.
    const past = (c.s - bus.s) * dir;
    if (past > 0 && past - (c.len + bus.len) / 2 < car.len + 3) return null;
  }
  if (road.oneway !== 0 && road.width >= 11) return ctx.takeOtherLane() ? { bus, line: null, encroaches: false, past: false, t: 0 } : null;

  const side = b.side; // the kerb the bus is at: go by on the other side
  const w = ctx.width(car);
  const line = bus.offset - side * ((w + ctx.width(bus)) / 2 + SIDE_GAP_M);
  if (Math.abs(line) + w / 2 > road.width / 2 - 0.1) return null; // no room on the road
  // Over the centre line: only if nothing will arrive while it is out there.
  const encroaches = road.oneway === 0 && line - w / 2 < 0;
  if (encroaches) {
    const seconds = Math.sqrt((2 * (to - from)) / ctx.accel) + 1.5;
    const end = to + car.len / 2;
    for (const c of ctx.cars) {
      let near: number; // how far along, in this car's direction, the oncoming vehicle's front is
      if (c.road === road && c.dir === -dir) {
        if (c.s * dir + c.len / 2 < from - car.len / 2) continue; // already gone by
        near = c.s * dir - c.len / 2;
      } else if (c.next?.road === road && c.next.dir === -dir) {
        const joins = road.cum[c.next.i] * dir;
        if (joins < from - car.len / 2) continue;
        near = joins + toLeave(c) - c.len / 2;
      } else continue;
      if (near < end + Math.max(c.v, 4) * seconds + 6) return null;
    }
  }
  return { bus, line, encroaches, past: false, t: 0 };
}

// Moves a pass on by dt. False once it is over (back in lane, or given up while still behind the bus).
export function stepPass(car: Car, around: Around, want: number, dt: number): boolean {
  const { bus } = around;
  around.t += dt;
  if (!around.past) {
    if (bus.road !== car.road) return false;
    const ahead = (car.s - bus.s) * car.dir;
    if (ahead > (bus.len + car.len) / 2 + 1) around.past = true;
    else if (around.t > GIVE_UP_S && ahead < -(bus.len + car.len) / 2) return false;
  }
  return !around.past || (around.line !== null && Math.abs(car.offset - want) > 0.15);
}

// How far a vehicle may come towards one that is out in its lane passing a bus (a gap to a stopped vehicle), or
// Infinity. Covers those about to turn into the road too.
export function gapToPassers(car: Car, passers: Car[]): number {
  let gap = Infinity;
  for (const p of passers) {
    if (p === car) continue;
    let d: number;
    if (p.road === car.road && p.dir === -car.dir) d = (p.s - car.s) * car.dir;
    else if (car.next?.road === p.road && car.next.dir === -p.dir) d = toLeave(car) + (p.s - p.road.cum[car.next.i]) * car.next.dir;
    else continue;
    const room = d - (p.len + car.len) / 2;
    if (room > 0 && room < gap) gap = room; // once alongside, both drive on
  }
  return gap;
}

