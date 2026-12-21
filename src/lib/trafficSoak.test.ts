// Long runs of the whole simulation on a small town, to catch what only shows after minutes: cars stuck for good,
// and vehicles driving into each other. The town has what real tiles have that once caught it out: a ring of short
// one-way pieces, a road that repeats a point at its end, a stub joined to nothing, lights, signs and dead ends.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { carPose, STUCK_S, Traffic, VEHICLES, type Car, type Pose } from "./trafficSim.ts";
import { Pedestrians } from "./trafficPedestrians.ts";

const Z = 14;
const LAT = 51.2;
const LON = -0.095;
const M_LAT = 1 / 111320; // degrees of latitude per metre
const M_LON = M_LAT / Math.cos((LAT * Math.PI) / 180);
// Everything is within a few hundred metres of the middle: one map tile holds it.
const tile = { z: Z, x: Math.floor(mercX(LON) * 2 ** Z), y: Math.floor(mercY(LAT) * 2 ** Z) };
const road = (cls: string, metres: [number, number][], over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls,
  oneway: 0,
  ramp: 0,
  coords: metres.map(([e, n]): [number, number] => [LON + e * M_LON, LAT + n * M_LAT]),
  tile,
  ...over,
});

function town(): RoadFeature[] {
  const out: RoadFeature[] = [];
  const at = [-240, -80, 80, 240];
  const cls = ["primary", "minor", "tertiary", "primary"];
  at.forEach((v, k) => {
    out.push(road(cls[k], [[-320, v], ...at.map((u): [number, number] => [u, v]), [320, v]]));
    out.push(road(cls[(k + 2) % 4], [[v, -320], ...at.map((u): [number, number] => [v, u]), [v, 320]]));
  });
  // A roundabout made of short one-way pieces (clockwise, as in Britain), with a road into each quarter.
  const ring = Array.from({ length: 16 }, (_, k): [number, number] => [160 + 14 * Math.sin((k * Math.PI) / 8), 160 + 14 * Math.cos((k * Math.PI) / 8)]);
  ring.forEach((p, k) => out.push(road("tertiary", [p, ring[(k + 1) % 16]], { oneway: 1 })));
  for (const [k, far] of [[0, [160, 240]], [4, [240, 160]], [8, [160, 80]], [12, [80, 160]]] as [number, [number, number]][]) out.push(road("tertiary", [ring[k], far]));
  // A cul-de-sac whose end point is written twice, and a stub that meets nothing.
  out.push(road("minor", [[-80, -240], [-40, -200], [-40, -199.9]]));
  out.push(road("service", [[20, 20], [28, 20]]));
  return out;
}

type Seen = { car: Car; s: number; road: Car["road"]; since: number; worst: number };
const seeded = (seed: number) => {
  let a = seed;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};

// Do two vehicles' bodies cross by more than a whisker? Centres and headings in metres.
type Box = { car: Car; x: number; y: number; fx: number; fy: number; hl: number; hw: number };
function cross(p: Box, q: Box): boolean {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  for (const [ax, ay] of [[p.fx, p.fy], [-p.fy, p.fx], [q.fx, q.fy], [-q.fy, q.fx]]) {
    const rp = Math.abs(p.fx * ax + p.fy * ay) * p.hl + Math.abs(-p.fy * ax + p.fx * ay) * p.hw;
    const rq = Math.abs(q.fx * ax + q.fy * ay) * q.hl + Math.abs(-q.fy * ax + q.fx * ay) * q.hw;
    if (Math.abs(dx * ax + dy * ay) > rp + rq) return false;
  }
  return true;
}

for (const seed of [1, 2, 3]) {
  test(`ten minutes of a busy town (seed ${seed}): nothing stands for good, nothing drives into anything`, () => {
    const net = buildNetwork(town());
    const rng = seeded(seed);
    const t = new Traffic(rng);
    const region = { x: mercX(LON), y: mercY(LAT), radiusM: 800 };
    const peds = new Pedestrians(rng);
    t.setClock(1000);
    t.setNetwork(net, region);
    peds.setNetwork(net, region);
    t.crossings = peds;
    const perM = net.roads[0].perM;
    const offScreen = (x: number, y: number) => Math.hypot(x - region.x, y - region.y) > 100 * perM;
    const seen = new Map<number, Seen>();
    const together = new Map<string, number>(); // a pair of vehicles -> seconds they have overlapped
    const pose: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };
    const dt = 0.05;
    let most = 0;
    for (let i = 0; i < 12000; i++) {
      const now = i * dt;
      if (i % 12 === 0) {
        t.maintain(region, offScreen);
        peds.maintain(region, offScreen);
      }
      t.step(dt);
      peds.step(dt, t.cars);
      most = Math.max(most, t.cars.length);
      const boxes: Box[] = [];
      for (const car of t.cars) {
        carPose(car, pose, dt);
        let v = seen.get(car.id);
        if (!v) seen.set(car.id, (v = { car, s: car.s, road: car.road, since: now, worst: 0 }));
        else if (v.road !== car.road || Math.abs(car.s - v.s) > 4) Object.assign(v, { road: car.road, s: car.s, since: now });
        v.worst = Math.max(v.worst, now - v.since);
        // Cyclists ride at the kerb and are passed closely; a vehicle shrinking away is as good as gone.
        if (car.kind !== "cyclist" && car.leaving === undefined)
          boxes.push({ car, x: pose.x / perM, y: pose.y / perM, fx: pose.fx, fy: pose.fy, hl: car.len / 2 - 0.3, hw: VEHICLES[car.kind].width / 2 - 0.3 });
      }
      if (i % 4) continue;
      for (let a = 0; a < boxes.length; a++)
        for (let b = a + 1; b < boxes.length; b++) {
          const p = boxes[a];
          const q = boxes[b];
          // Queued in one lane of one road: never into each other, not even for a moment.
          if (p.car.key !== q.car.key || Math.abs(p.x - q.x) > 14 || Math.abs(p.y - q.y) > 14 || !cross(p, q)) continue;
          const key = `${p.car.id}-${q.car.id}`;
          together.set(key, (together.get(key) ?? 0) + 4 * dt);
        }
    }
    const worst = Math.max(...[...seen.values()].map((v) => v.worst));
    assert.ok(most > 60, `only ${most} vehicles`);
    // The front of a queue leaves after STUCK_S at most, anything behind it half as long again.
    assert.ok(worst <= STUCK_S * 1.5 + 2, `a vehicle stood ${worst.toFixed(0)} s`);
    assert.ok(t.gaveUp < seen.size * 0.02, `${t.gaveUp} of ${seen.size} vehicles had to be removed`);
    const long = [...together.values()].filter((s) => s > 1).length;
    assert.equal(long, 0, `${long} pairs of queued vehicles overlapped`);
  });
}

test("a road that repeats its end point is not its own way on: the car at the end turns round", () => {
  const net = buildNetwork([road("minor", [[0, 0], [60, 0], [60.1, 0]])]);
  const t = new Traffic(seeded(4));
  t.setNetwork(net, { x: mercX(LON), y: mercY(LAT), radiusM: 500 });
  const car = t.cars[0];
  t.cars.length = 0;
  t.cars.push(car);
  Object.assign(car, { road: net.roads[0], s: 40, dir: 1, v: 6, kind: "hatchback", len: 4.3, speedFactor: 1, next: undefined, prev: undefined });
  let back = false;
  for (let i = 0; i < 1200; i++) {
    t.step(0.05);
    assert.ok(car.s > -1 && car.s < net.roads[0].length + 1, `ran off the road to ${car.s.toFixed(0)} m`);
    if (car.dir === -1 && car.s < 30) back = true;
  }
  assert.ok(back, "came back the other way");
});

test("a full one-way loop does not lock: a car does not stand for good at a junction because its own queue is ahead", () => {
  // A square of one-way road 30 m a side, with a road coming into one corner to make that a junction.
  const side: [[number, number], [number, number]][] = [[[0, 0], [30, 0]], [[30, 0], [30, 30]], [[30, 30], [0, 30]], [[0, 30], [0, 0]]];
  const net = buildNetwork([...side.map((s) => road("tertiary", s, { oneway: 1 })), road("tertiary", [[-60, -30], [0, 0]], { oneway: 1 })]);
  const t = new Traffic(seeded(4));
  t.setNetwork(net, { x: mercX(LON), y: mercY(LAT), radiusM: 500 });
  const loop = side.map(([a]) => net.roads.find((r) => Math.abs(r.xs[0] - mercX(LON + a[0] * M_LON)) < 1e-9 && Math.abs(r.ys[0] - mercY(LAT + a[1] * M_LAT)) < 1e-9)!);
  const template = t.cars[0];
  // Eighteen cars in 120 m: nose to tail but for a few metres.
  t.cars = Array.from({ length: 18 }, (_, k): Car => {
    const d = (k * 120) / 18;
    const r = loop[Math.floor(d / 30)];
    return { ...template, id: 100 + k, road: r, s: d % 30, dir: 1, v: 0, kind: "hatchback", len: 4.3, speedFactor: 1, offset: 0, next: undefined, prev: undefined, boxes: undefined, waiting: undefined, bus: undefined };
  });
  // Five minutes: long enough for the two-minute removal to show if the ring locks.
  for (let i = 0; i < 6000; i++) t.step(0.05);
  assert.equal(t.gaveUp, 0, `${t.gaveUp} cars removed as stuck`);
});

test("a car drives off the far end of a one-way motorway without braking to a stop", () => {
  const net = buildNetwork([road("motorway", [[-200, 0], [200, 0]], { oneway: 1 })]);
  const t = new Traffic(seeded(4));
  t.setNetwork(net, { x: mercX(LON), y: mercY(LAT), radiusM: 500 });
  const car = t.cars[0];
  t.cars = [car];
  Object.assign(car, { road: net.roads[0], s: 100, dir: 1, v: 28, kind: "hatchback", len: 4.3, speedFactor: 1, next: undefined, prev: undefined });
  let slowest = car.v;
  for (let i = 0; i < 600 && t.cars.length; i++) {
    t.step(0.05);
    slowest = Math.min(slowest, car.v);
  }
  assert.equal(t.cars.length, 0, "it left");
  assert.ok(slowest > 20, `it slowed to ${slowest.toFixed(0)} m/s`);
});
