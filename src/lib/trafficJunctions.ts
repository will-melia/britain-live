// Traffic signals and road signs for the simulated cars. Pure code, so it can be tested.
//
// The map tiles carry no traffic-signal or sign data, and there is no other feed for it, so what controls each
// junction is worked out from the road network itself, by fixed rules (below). Nothing is random: the choices
// that are not decided by the road classes are drawn from a hash of the junction's own point, so every visitor
// sees the same lights at the same places, and the same timings, however the map was reached.
//
// Which junctions get what (UK style). A junction is a point where three or more roads' arms meet; arms that
// run the same way (the two halves of a dual carriageway, or a road's own two directions) count as one leg.
// Road class ranks: trunk 5, primary 4, secondary 3, tertiary 2, minor 1, service 0. Motorway junctions
// (slip roads) are left alone.
//   Traffic lights when any of:
//     - four or more legs, two or more of them secondary or better (two main roads cross);
//     - two or more legs primary or trunk (A roads meet);
//     - four or more legs, all tertiary or better (a crossing of ordinary through roads);
//     - three legs, two of them secondary, and the junction's hash is under one half (some T junctions).
//   Otherwise, where the legs are not all of one class: every arm of a lower class than the best gives way to
//   the best. A hash of one in eight of those where the gap is two classes or more (a service or minor road
//   onto a main road) is a STOP sign instead. Junctions whose legs are all one class keep the plain first-come
//   turn-taking of the junction box (a mini-roundabout, a village crossroads).
//
// Lights run two phases, with the arms that run along the best road (within 45 degrees of it) in the first
// and all the others in the second. Each phase is green for 20 to 40 s (the main road's longer), then amber
// for AMBER_S, then ALL_RED_S of red for both while the junction clears. The cycle starts at a different point
// at every junction (a hash again), and the state at any moment is a function of the shared clock alone, so it
// does not depend on the frame rate.

import { nodeKey, refsAt, type Network, type Road } from "./trafficNetwork.ts";
import { BOX_MIN_R } from "./trafficBoxes.ts";
import type { Car } from "./trafficSim.ts";

export const RANK: Record<string, number> = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, minor: 1, service: 0 };
const rankOf = (cls: string) => RANK[cls] ?? 1;

export const AMBER_S = 3;
export const ALL_RED_S = 1.5;
const STOP_HOLD_S = 1.5; // a car at a STOP sign stands this long before it may go on, if clear
const SIGNAL_PATIENCE_S = 100; // a car that has stood this long at a red light goes on anyway: nothing locks up
const COMFORT_DECEL = 3; // m/s²: amber is only run when it cannot be stopped for at this rate
const ARM_LOOK_M = 6; // an arm's bearing is taken this far along the road (or to its end)
const SAME_LEG_COS = Math.cos((25 * Math.PI) / 180); // arms within 25 degrees of each other are one leg

export type Light = 0 | 1 | 2; // green, amber, red
export const GREEN: Light = 0;
export const AMBER: Light = 1;
export const RED: Light = 2;

export type Sign = "give-way" | "stop";

// One road leaving the junction point.
export type Arm = {
  road: Road;
  i: number; // the road's vertex at the junction
  side: 1 | -1; // the arm runs towards higher (1) or lower (-1) vertices from i
  bx: number; // unit bearing away from the junction, Mercator x east
  by: number; // and y south
  rank: number;
  inbound: boolean; // vehicles can arrive at the junction along it
  phase: number; // signals: which phase this arm is green in
  yields: Sign | null; // give way / stop lines: the sign this arm has
};

export type SignalTiming = { g0: number; g1: number; cycle: number; offset: number };

export type Junction = {
  key: number; // the lowest vertex key of its points: the same whichever of them it was found from
  x: number; // Mercator
  y: number;
  kind: "signal" | "priority";
  arms: Arm[];
  legs: number;
  r: number; // distance from the point to the stop line, metres: the junction box's radius
  timing: SignalTiming | null;
};

// What a junction asks of a car heading for it.
export const DUTY_NONE = 0;
export const DUTY_STOP = 1; // stop at the line: red or amber light, or standing at a STOP sign
export const DUTY_YIELD = 2; // give way: go only when no main road traffic would be crossed (see Traffic.boxGap)

export type SignState = { key: number; t: number; go: boolean };
export type Approach = { car: Car; i: number; atEnd: boolean; r: number };

function hash01(key: number, salt: number): number {
  let h = Math.imul(Math.floor(key / 4294967296), 0x9e3779b1) ^ (key % 4294967296) ^ Math.imul(salt + 1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// The light a phase shows at this time (seconds, on the shared clock).
export function signalLight(t: SignalTiming, phase: number, time: number): Light {
  let u = (time + t.offset) % t.cycle;
  if (u < 0) u += t.cycle;
  const start = phase === 0 ? 0 : t.g0 + AMBER_S + ALL_RED_S;
  const green = phase === 0 ? t.g0 : t.g1;
  let d = u - start;
  if (d < 0) d += t.cycle;
  if (d < green) return GREEN;
  if (d < green + AMBER_S) return AMBER;
  return RED;
}

const armKey = (roadN: number, i: number, side: 1 | -1) => (roadN * 1048576 + i) * 2 + (side === 1 ? 1 : 0);

function armBearing(road: Road, i: number, side: 1 | -1): [number, number] {
  const last = road.cum.length - 1;
  let j = i + side;
  while (j + side >= 0 && j + side <= last && Math.abs(road.cum[j] - road.cum[i]) < ARM_LOOK_M) j += side;
  const dx = road.xs[j] - road.xs[i];
  const dy = road.ys[j] - road.ys[i];
  const l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
}

// Works out what controls the junction at these road points, or null for a plain one (or no junction at all).
// refs are every road vertex at the point; canon is its key.
function buildJunction(canon: number, refs: ReturnType<typeof refsAt>): Junction | null {
  const arms: Arm[] = [];
  let width = 0;
  let sx = 0;
  let sy = 0;
  for (const { road, i } of refs) {
    width = Math.max(width, road.width);
    sx += road.xs[i];
    sy += road.ys[i];
    for (const side of [-1, 1] as const) {
      if (i + side < 0 || i + side >= road.cum.length) continue;
      const [bx, by] = armBearing(road, i, side);
      // A car arriving along this arm heads the other way: towards lower vertices if the arm runs to higher ones.
      const dir = (side * -1) as 1 | -1;
      arms.push({ road, i, side, bx, by, rank: rankOf(road.cls), inbound: road.oneway === 0 || road.oneway === dir, phase: 0, yields: null });
    }
  }
  if (arms.length < 3) return null;

  // Legs: arms running the same way are one.
  const legs: { bx: number; by: number; rank: number }[] = [];
  for (const a of arms) {
    const leg = legs.find((l) => l.bx * a.bx + l.by * a.by > SAME_LEG_COS);
    if (leg) leg.rank = Math.max(leg.rank, a.rank);
    else legs.push({ bx: a.bx, by: a.by, rank: a.rank });
  }
  if (legs.length < 3) return null;
  const top = legs.reduce((m, l) => (l.rank > m.rank ? l : m), legs[0]);
  if (top.rank >= RANK.motorway) return null;
  const main = legs.filter((l) => l.rank >= RANK.secondary).length;
  const aRoads = legs.filter((l) => l.rank >= RANK.primary).length;
  const through = legs.filter((l) => l.rank >= RANK.tertiary).length;

  const x = sx / refs.length;
  const y = sy / refs.length;
  const r = Math.max(BOX_MIN_R, width / 2);
  const lights =
    (legs.length >= 4 && main >= 2) || aRoads >= 2 || (legs.length >= 4 && through >= 4) || (legs.length === 3 && main >= 2 && hash01(canon, 1) < 0.5);

  if (lights) {
    // Phase 0: along the best road. Phase 1: the rest. Both need a way in, or there is nothing to stop.
    for (const a of arms) a.phase = Math.abs(a.bx * top.bx + a.by * top.by) > 0.7 ? 0 : 1;
    const in0 = arms.some((a) => a.inbound && a.phase === 0);
    const in1 = arms.some((a) => a.inbound && a.phase === 1);
    if (in0 && in1) {
      const sideRank = Math.max(...arms.filter((a) => a.phase === 1).map((a) => a.rank));
      const g0 = 24 + 16 * hash01(canon, 2); // 24..40 s
      const g1 = sideRank < top.rank ? 20 + 8 * hash01(canon, 3) : 24 + 16 * hash01(canon, 3); // 20..28 s for a side road
      const cycle = g0 + g1 + 2 * (AMBER_S + ALL_RED_S);
      return { key: canon, x, y, kind: "signal", arms, legs: legs.length, r, timing: { g0, g1, cycle, offset: hash01(canon, 4) * cycle } };
    }
  }

  // Give way / stop: every arm of a lower class than the best yields to it.
  let any = false;
  for (const a of arms) {
    if (a.rank >= top.rank) continue;
    a.yields = top.rank - a.rank >= 2 && hash01(canon, 5) < 0.125 ? "stop" : "give-way";
    if (a.inbound) any = true;
  }
  return any ? { key: canon, x, y, kind: "priority", arms, legs: legs.length, r, timing: null } : null;
}

export class JunctionControl {
  time = 0; // the shared clock, seconds
  private net: Network | null = null;
  private byVertex = new Map<number, Junction | null>(); // a road vertex's node key -> its junction
  private byKey = new Map<number, Junction | null>(); // junction key -> junction
  private arms = new Map<number, { junction: Junction; arm: Arm } | null>();
  private list: Junction[] | null = null;
  private cur = new Map<number, Approach[]>(); // junction box -> main road cars coming up to it, this step
  private prev = new Map<number, Approach[]>(); // and last step
  private none: Approach[] = [];

  setNetwork(net: Network) {
    this.net = net;
    this.byVertex.clear();
    this.byKey.clear();
    this.arms.clear();
    this.list = null;
    this.cur.clear();
    this.prev.clear();
  }

  // The junction at a point of the network (a road vertex), or null when it is not one, or a plain one.
  at(x: number, y: number): Junction | null {
    if (!this.net) return null;
    const vk = nodeKey(x, y);
    const had = this.byVertex.get(vk);
    if (had !== undefined) return had;
    const refs = refsAt(this.net, x, y);
    let canon = Infinity;
    for (const { road, i } of refs) canon = Math.min(canon, nodeKey(road.xs[i], road.ys[i]));
    let j = this.byKey.get(canon);
    if (j === undefined) {
      j = buildJunction(canon, refs);
      this.byKey.set(canon, j);
      if (j) for (const arm of j.arms) this.arms.set(armKey(arm.road.n, arm.i, arm.side), { junction: j, arm });
    }
    this.byVertex.set(vk, j);
    return j;
  }

  // Every controlled junction in the network (for drawing).
  all(): Junction[] {
    if (this.list || !this.net) return this.list ?? [];
    const out = new Set<Junction>();
    for (const refs of this.net.nodes.values()) {
      if (refs.length < 2) continue; // a point only one road has is no junction
      const j = this.at(refs[0].road.xs[refs[0].i], refs[0].road.ys[refs[0].i]);
      if (j) out.add(j);
    }
    return (this.list = [...out]);
  }

  // The arm a vehicle arrives along, heading for vertex i of its road in direction dir.
  private armOf(road: Road, i: number, dir: 1 | -1) {
    const k = armKey(road.n, i, (dir * -1) as 1 | -1);
    let hit = this.arms.get(k);
    if (hit === undefined) {
      this.at(road.xs[i], road.ys[i]);
      hit = this.arms.get(k);
      if (hit === undefined) {
        hit = null;
        this.arms.set(k, null);
      }
    }
    return hit;
  }

  // The light the arm of a signalised junction is showing now.
  lightOf(j: Junction, arm: Arm): Light {
    return j.timing ? signalLight(j.timing, arm.phase, this.time) : GREEN;
  }

  // Is the arm a vehicle arrives along (see duty) showing red or amber?
  stops(road: Road, dir: 1 | -1, i: number): boolean {
    const hit = this.armOf(road, i, dir);
    return !!hit && this.lightOf(hit.junction, hit.arm) !== GREEN;
  }

  // Moves the clock on and starts a new round of "who is coming up to which junction".
  step(dt: number) {
    this.time += dt;
    const t = this.prev;
    this.prev = this.cur;
    this.cur = t;
    this.cur.clear();
  }

  // Main road cars that came up to the junction box in the last step.
  priorityCars(key: number): Approach[] {
    return this.prev.get(key) ?? this.none;
  }

  // What the junction ahead asks of this car: it is heading for vertex i of this road (its own, or one it will
  // take), direction dir, and its front is `line` metres short of the stop line (negative: over it). hard is the
  // hardest it can brake; atEnd and r describe the junction, for the list of main road cars. box names the junction
  // box it is part of, which that list is kept by.
  duty(car: Car, road: Road, dir: 1 | -1, i: number, atEnd: boolean, r: number, line: number, dt: number, hard: number, box: number): number {
    const v = car.v;
    // Close enough to matter: a signal is seen from its braking distance, give way traffic from a few seconds out.
    if (line > (v * v) / 5 + v * 4 + 8) return DUTY_NONE;
    const hit = this.armOf(road, i, dir);
    if (!hit) return DUTY_NONE;
    const { junction: jn, arm } = hit;
    let s = car.sign;
    if (!s || s.key !== jn.key) s = car.sign = { key: jn.key, t: 0, go: false };

    if (jn.kind === "signal") {
      const light = this.lightOf(jn, arm);
      if (light === GREEN) {
        s.go = false;
        s.t = 0;
        return DUTY_NONE;
      }
      if (s.go) return DUTY_NONE;
      // Already over the line, or too close to stop comfortably for amber (or at all for red): carry on through.
      const canStop = light === AMBER ? (v * v) / (2 * COMFORT_DECEL) : (v * v) / (2 * hard * 0.8);
      if (v < 0.5 ? line < -1.5 : line < 0.3 || line < canStop) {
        s.go = true;
        return DUTY_NONE;
      }
      if (v < 0.3 && line < 4) {
        s.t += dt;
        if (s.t > SIGNAL_PATIENCE_S) {
          s.go = true;
          return DUTY_NONE;
        }
      }
      return DUTY_STOP;
    }

    if (!arm.yields) {
      // A main road car: noted, so cars waiting to join do not pull out in front of it.
      const list = this.cur.get(box);
      const entry = { car, i, atEnd, r };
      if (list) list.push(entry);
      else this.cur.set(box, [entry]);
      return DUTY_NONE;
    }
    if (arm.yields === "stop" && !s.go && s.t < STOP_HOLD_S && line > -1) {
      if (v < 0.3 && line < 4) s.t += dt;
      return DUTY_STOP;
    }
    return DUTY_YIELD;
  }
}
