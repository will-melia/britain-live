import assert from "node:assert/strict";
import { test } from "node:test";
import { BusStopIndex, type BusStopPoint } from "./busStops.ts";
import { adjustKind, DWELL_MAX_S, DWELL_MIN_S, endDwell, newBus, planStop, roadWeight, type BusCar } from "./busService.ts";
import { buildTileRoads, joinTiles, mercX, mercY, unitsPerMetre, type Road, type RoadFeature } from "./trafficNetwork.ts";
import { Traffic, VEHICLES, type Car } from "./trafficSim.ts";

const Z = 14;
const lat = 51.2;
const tileAt = (lon: number, la: number) => ({ z: Z, x: Math.floor(mercX(lon) * 2 ** Z), y: Math.floor(mercY(la) * 2 ** Z) });
const east = (lon0: number, lon1: number, over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "tertiary",
  oneway: 0,
  ramp: 0,
  coords: [[lon0, lat], [lon1, lat]],
  tile: tileAt(lon0, lat),
  ...over,
});
const perM = unitsPerMetre(mercY(lat));
// Longitude this many metres east of the west end of the test road (inside one map tile, so it is not cut short).
const W = -0.416;
const L = (m: number) => W + (m * 0.0083) / 578;
// A stop post at this longitude, this many metres north (positive) or south of the road line.
const post = (lon: number, northM: number, name = "Stop"): BusStopPoint => ({ x: mercX(lon), y: mercY(lat) - northM * perM, name });
const seeded = () => {
  let a = 777;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const region = { x: mercX(L(290)), y: mercY(lat), radiusM: 2000 };

const network = (features: RoadFeature[], points: BusStopPoint[]) => {
  const stops = new BusStopIndex();
  stops.addTile("t", points);
  const roads = buildTileRoads(tileAt(features[0].coords[0][0], lat), features, { stops });
  return { net: joinTiles([roads]), roads };
};

test("stops are tied to the road they are by, to the direction they are on the left of, and not near the ends", () => {
  // The road runs about 580 m east. North of an eastbound road is its left.
  const { roads } = network(
    [east(L(0), L(578))],
    [post(L(240), 5, "north"), post(L(280), -5, "south"), post(L(300), 40, "far"), post(L(2), 5, "at the start"), post(L(576), 5, "at the end")],
  );
  const road = roads[0];
  const byName = (n: string) => road.stops?.filter((s) => s.name === n) ?? [];
  assert.equal(byName("north").length, 1);
  assert.equal(byName("north")[0].dir, 1);
  assert.equal(byName("north")[0].side, 1);
  assert.equal(byName("south")[0].dir, -1);
  assert.equal(byName("south")[0].side, -1);
  assert.equal(byName("far").length, 0, "40 m off is not on this road");
  assert.equal(byName("at the start").length, 0, "no stops on the first and last stretch: that is a junction");
  assert.equal(byName("at the end").length, 0);
  // Ordered by distance along, and the post is drawn just outside the road's drawn edge.
  const s = road.stops!;
  assert.ok(s.every((st, i) => !i || s[i - 1].s <= st.s));
  const north = byName("north")[0];
  const off = Math.abs(north.y - mercY(lat)) / perM;
  assert.ok(off > road.width / 2 && off < road.width / 2 + 3, `post ${off.toFixed(1)} m off a ${road.width} m road`);
  assert.ok(Math.abs(north.s - 240) < 15);
});

test("a stop on a one-way road serves that road's direction, and a pair of posts close together is one stop", () => {
  const { roads } = network([east(L(0), L(578), { oneway: -1 })], [post(L(240), 5), post(L(241.5), 5.5), post(L(300), -5)]);
  const stops = roads[0].stops!;
  assert.ok(stops.every((s) => s.dir === -1));
  assert.equal(stops.length, 2, "two posts 1.5 m apart are one stop");
});

test("the stop index keeps each post once and finds those in a rectangle", () => {
  const idx = new BusStopIndex();
  const a = post(L(240), 5);
  assert.equal(idx.addTile("a", [a, a]), true);
  assert.equal(idx.addTile("a", [post(L(900), 5)]), false);
  idx.addTile("b", [a, post(L(900), 5)]);
  assert.equal(idx.size, 2);
  assert.equal(idx.inRect({ x0: mercX(L(0)), x1: mercX(L(500)), y0: mercY(lat) - 0.001, y1: mercY(lat) + 0.001 }).length, 1);
  assert.equal(idx.inRect({ x0: 0.1, x1: 0.1001, y0: 0.1, y1: 0.1001 }).length, 0);
  idx.clear();
  assert.equal(idx.size, 0);
});

// A bus at the start of the road with a clear road and one stop at about the middle, served for sure.
const busRun = (opts: { stopAtM?: number; lead?: boolean } = {}) => {
  const lon = L(opts.stopAtM ?? 300);
  const { net, roads } = network([east(L(0), L(578))], [post(lon, 5)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  (t as unknown as { rng: () => number }).rng = () => 0.1; // always serves, shortest wait
  const [bus, other] = t.cars;
  t.cars.length = 0;
  t.cars.push(bus);
  const road = roads[0];
  Object.assign(bus, {
    kind: "bus",
    len: VEHICLES.bus.length,
    road,
    s: 60,
    dir: 1,
    lane: 1,
    v: 9,
    speedFactor: 1,
    next: undefined,
    prev: undefined,
    bus: newBus(),
    offset: 1.9,
    boxes: undefined,
    waiting: undefined,
  });
  return { t, road, bus, other: other as Car | undefined };
};

test("a bus pulls up at its stop, eases to the kerb, waits 10 to 30 s, then pulls out and carries on", () => {
  const { t, road, bus } = busRun();
  const stop = road.stops!.find((s) => s.dir === 1)!;
  let stoppedAt = -1;
  let dwellStart = 0;
  let dwellEnd = 0;
  let maxPull = 0;
  let pastAt = -1;
  const dt = 0.05;
  for (let i = 0; i < 3000 && pastAt < 0; i++) {
    t.step(dt);
    const now = i * dt;
    if (bus.bus!.dwell > 0 && stoppedAt < 0) {
      stoppedAt = bus.s;
      dwellStart = now;
    }
    if (stoppedAt >= 0 && dwellEnd === 0 && bus.bus!.dwell <= 0) dwellEnd = now;
    maxPull = Math.max(maxPull, bus.bus!.pull);
    if (stoppedAt >= 0 && dwellEnd > 0 && bus.s > stop.s + 60) pastAt = now;
  }
  assert.ok(stoppedAt > 0, "it stopped at the stop");
  // Its front is just past the post.
  assert.ok(Math.abs(stoppedAt + bus.len / 2 - stop.s) < 3, `front at ${(stoppedAt + bus.len / 2 - stop.s).toFixed(1)} m from the post`);
  assert.ok(dwellEnd - dwellStart >= DWELL_MIN_S - 0.2 && dwellEnd - dwellStart <= DWELL_MAX_S + 0.2, `waited ${(dwellEnd - dwellStart).toFixed(1)} s`);
  assert.ok(maxPull > 0, "it eased over to the kerb");
  assert.ok(pastAt > 0, "and carried on");
  assert.equal(bus.bus!.pull, 0, "back in its lane");
});

test("the traffic behind a bus at a stop waits, then carries on, and never overlaps it", () => {
  const { t, road, bus, other } = busRun();
  const car = other ?? t.cars[0];
  // A car behind it in the same lane, wanting to go faster.
  const follower: Car = { ...bus, id: 999, kind: "hatchback", len: VEHICLES.hatchback.length, s: 20, v: 11, speedFactor: 1, bus: undefined, offset: bus.offset, key: bus.key };
  t.cars.push(follower);
  // Something stands in the oncoming lane just past the stop, so there is no going round (see busPass.test.ts).
  t.cars.push({ ...follower, id: 998, s: 322, dir: -1, v: 0, speedFactor: 0.0001 });
  void car;
  let slowestBehind = Infinity;
  let overlapped = false;
  let passedStop = false;
  for (let i = 0; i < 3000 && !passedStop; i++) {
    t.step(0.05);
    if (bus.bus!.dwell > 0) slowestBehind = Math.min(slowestBehind, follower.v);
    if (follower.road === bus.road && bus.s - follower.s < (bus.len + follower.len) / 2 - 0.2 && bus.s > follower.s) overlapped = true;
    if (follower.s > road.stops![0].s + 30) passedStop = true;
  }
  assert.ok(slowestBehind < 0.5, "it waited behind the bus while it stood");
  assert.ok(!overlapped);
  assert.ok(passedStop, "and went on once the bus pulled out");
});

test("on a wide one-way road a bus moves to the lane beside its stop, on either side", () => {
  for (const [northM, side] of [[9, 1], [-9, -1]] as const) {
    const { net, roads } = network([east(L(0), L(578), { cls: "primary", oneway: 1 })], [post(L(300), northM)]);
    const t = new Traffic(seeded());
    t.setNetwork(net, region);
    (t as unknown as { rng: () => number }).rng = () => 0.1;
    const bus = t.cars[0];
    t.cars.length = 0;
    t.cars.push(bus);
    const road = roads[0];
    Object.assign(bus, { kind: "bus", len: VEHICLES.bus.length, road, s: 60, dir: 1, lane: -side, v: 9, speedFactor: 1, next: undefined, prev: undefined, bus: newBus(), boxes: undefined, waiting: undefined });
    for (let i = 0; i < 1500 && bus.bus!.dwell <= 0; i++) t.step(0.05);
    for (let i = 0; i < 40; i++) t.step(0.05);
    assert.ok(bus.bus!.dwell > 0, "stopped");
    assert.equal(bus.lane, side);
    assert.ok(bus.offset * side > road.width / 4 - 0.1, `at the kerb on its side: ${bus.offset.toFixed(1)} m`);
  }
});

test("a bus stuck in a queue short of its stop gives up on it, so nothing waits for it for ever", () => {
  const { t, bus, road } = busRun();
  // A car that never moves, 40 m before the stop, in the bus's lane.
  const blocker: Car = { ...bus, id: 998, kind: "hatchback", len: 4.3, s: road.stops![0].s - 40, v: 0, speedFactor: 0.0001, bus: undefined, key: bus.key };
  t.cars.push(blocker);
  for (let i = 0; i < 2400; i++) {
    blocker.v = 0;
    t.step(0.05);
  }
  assert.equal(bus.bus!.serve, false, "it stopped trying for that stop");
  assert.equal(bus.bus!.dwell, 0);
});

test("a stop right by a junction is not used", () => {
  // A side road meets the main road at about the same place as the stop.
  const lon = L(290);
  const side: RoadFeature = { cls: "tertiary", oneway: 0, ramp: 0, coords: [[lon, lat], [lon, lat - 0.002]], tile: tileAt(lon, lat) };
  const { net, roads } = network([east(L(0), L(578)), side], [post(L(298), 5)]);
  const main = roads.find((r) => r.cls === "tertiary" && r.length > 300)!;
  assert.ok(main.stops?.length, "bound to the road");
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  (t as unknown as { rng: () => number }).rng = () => 0.1;
  const bus = t.cars[0];
  t.cars.length = 0;
  t.cars.push(bus);
  Object.assign(bus, { kind: "bus", len: VEHICLES.bus.length, road: main, s: 100, dir: 1, lane: 1, v: 9, speedFactor: 1, next: undefined, prev: undefined, bus: newBus(), boxes: undefined, waiting: undefined });
  let dwelled = false;
  for (let i = 0; i < 1200 && bus.road === main; i++) {
    t.step(0.05);
    if (bus.bus && bus.bus.dwell > 0) dwelled = true;
  }
  assert.equal(dwelled, false);
});

test("buses prefer roads with stops: when turning, and when spawning", () => {
  const stops = [{ id: 1, s: 100, dir: 1 as const, side: 1 as const, x: 0, y: 0, fx: 1, fy: 0 }];
  assert.equal(roadWeight(undefined), 1);
  assert.ok(roadWeight(stops) > 3);
  assert.ok(roadWeight([{ ...stops[0], lines: ["24"] }], "24") > roadWeight(stops, "9"), "and its own route's most");
  // A bus on a road with no stops is mostly some other vehicle; a road with stops has a few more buses.
  let busesOff = 0;
  let busesOn = 0;
  for (let i = 0; i < 1000; i++) {
    if (adjustKind("bus", false, true, i / 1000) === "bus") busesOff++;
    if (adjustKind("hatchback", true, true, i / 1000) === "bus") busesOn++;
  }
  assert.ok(busesOff < 250 && busesOff > 0, `${busesOff} of 1000 keep to a road with no stops`);
  assert.ok(busesOn > 30 && busesOn < 150, `${busesOn} of 1000 cars become buses on a road with stops`);
  assert.equal(adjustKind("hatchback", true, false, 0.001), "hatchback", "never on a service road or lane");
  assert.equal(adjustKind("lorry", true, true, 0.001), "lorry");

  // At a fork, a bus mostly takes the arm with stops.
  const lon = L(290);
  const a = east(L(0), lon);
  const withStops = east(lon, L(578));
  const without: RoadFeature = { cls: "tertiary", oneway: 0, ramp: 0, coords: [[lon, lat], [lon + 0.003, lat - 0.003]], tile: tileAt(lon, lat) };
  const { net, roads } = network([a, withStops, without], [post(L(400), 5)]);
  const into = roads.find((r) => Math.abs(r.xs[0] - mercX(L(0))) < 1e-9)!;
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const bus = t.cars[0];
  Object.assign(bus, { kind: "bus", road: into, s: 10, dir: 1, lane: 1, bus: newBus(), next: undefined });
  const choose = (t as unknown as { choose: (c: Car) => { road: Road } | null }).choose.bind(t);
  let withCount = 0;
  for (let i = 0; i < 400; i++) if (choose(bus)?.road.stops?.length) withCount++;
  assert.ok(withCount > 280, `${withCount} of 400 turns took the road with stops`);
});

test("two posts a metre or two apart are one stop: served at one, a bus does not turn back to the other", () => {
  const stop = (id: number, s: number) => ({ id, s, dir: 1 as const, side: 1 as const, x: 0, y: 0, fx: 1, fy: 0 });
  const road = { stops: [stop(1, 100), stop(2, 101.5)], width: 9, oneway: 0 as const };
  const car: BusCar = { id: 1, s: 96, dir: 1, v: 0, len: 10, lane: 1, road, bus: newBus() };
  let served = 0;
  for (let i = 0; i < 100; i++) {
    if (!planStop(car, 2.5, 0.05, () => 0, () => true)?.arrived) continue;
    served++;
    endDwell(car.bus!);
  }
  assert.equal(served, 1);
});
