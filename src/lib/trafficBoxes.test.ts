import assert from "node:assert/strict";
import { test } from "node:test";
import { conflict, JunctionMap, type BoxPath } from "./trafficBoxes.ts";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { focusWeight, Traffic } from "./trafficSim.ts";

const lat = 51.2;
const lon = -0.1;
const M_LAT = 1 / 111_320;
const M_LON = M_LAT / Math.cos((lat * Math.PI) / 180);
const tile = { z: 14, x: Math.floor(mercX(lon) * 2 ** 14), y: Math.floor(mercY(lat) * 2 ** 14) };
// Points in metres east and north of the middle.
const feature = (pts: [number, number][], over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "minor",
  oneway: 0,
  ramp: 0,
  coords: pts.map(([x, y]) => [lon + x * M_LON, lat + y * M_LAT]),
  tile,
  ...over,
});
const region = { x: mercX(lon), y: mercY(lat), radiusM: 1200 };

// Two side roads off one road, this far apart.
const boxesAt = (apart: number) => {
  const net = buildNetwork([
    feature([[-100, 0], [0, 0], [apart, 0], [100, 0]]),
    feature([[0, 0], [0, 60]]),
    feature([[apart, 0], [apart, -60]]),
  ]);
  const junctions = new JunctionMap(net);
  const main = net.roads.find((r) => r.xs.length === 4)!;
  return new Set(junctions.on(main).map((j) => j.p.box.id)).size;
};

test("junctions too close to wait between are one box", () => {
  assert.equal(boxesAt(8), 1);
  assert.equal(boxesAt(40), 2);
});

const path = (inKey: number, outKey: number, pts: number[], zip = false) =>
  ({
    inKey,
    outKey,
    zip,
    pts,
    x0: Math.min(pts[0], pts[2]),
    y0: Math.min(pts[1], pts[3]),
    x1: Math.max(pts[0], pts[2]),
    y1: Math.max(pts[1], pts[3]),
    w: 1.9,
  }) as BoxPath;

test("ways through a box conflict when they cross, not when they queue, zip or pass clear", () => {
  const east = path(1, 2, [-8, 0, 8, 0]);
  assert.equal(conflict(east, path(3, 4, [0, -8, 0, 8])), true);
  assert.equal(conflict(east, path(1, 4, [0, -8, 0, 8])), false, "same lane in");
  assert.equal(conflict(path(1, 2, [-8, 0, 8, 0], true), path(3, 2, [0, -8, 8, 0], true)), false, "zip merge");
  assert.equal(conflict(east, path(3, 4, [-8, 5, 8, 5])), false, "passes clear");
});

test("a small closed road is a one-way roundabout, a long loop is not", () => {
  const circle = (r: number): [number, number][] =>
    Array.from({ length: 17 }, (_, i) => [r * Math.cos((i / 16) * 2 * Math.PI), r * Math.sin((i / 16) * 2 * Math.PI)]);
  const [small] = buildNetwork([feature(circle(20))]).roads;
  assert.equal(small.ring, true);
  assert.notEqual(small.oneway, 0);
  const [big] = buildNetwork([feature(circle(150))]).roads;
  assert.ok(!big.ring);
  assert.equal(big.oneway, 0);
});

test("streets are fuller near the middle of the view than far from it", () => {
  const [street] = buildNetwork([feature([[-50, 0], [50, 0]])]).roads;
  const far = { ...region, x: mercX(lon + 1000 * M_LON) };
  assert.ok(focusWeight(street, region) > 1);
  assert.ok(focusWeight(street, far) < 1);
});

test("a car does not turn back and forth for ever on a tiny dead end", () => {
  const net = buildNetwork([feature([[-200, 0], [0, 0]]), feature([[0, 0], [200, 0]]), feature([[0, 0], [0, 2.7]])]);
  let a = 12345;
  const traffic = new Traffic(() => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32));
  traffic.setNetwork(net, region);
  traffic.maintain(region, () => true);
  const stub = net.roads.find((r) => r.length < 5)!;
  const car = traffic.cars[0];
  assert.ok(car);
  traffic.cars.length = 0;
  traffic.cars.push(Object.assign(car, { road: stub, dir: 1 as const, s: 0.5, v: 2, next: undefined, boxes: undefined, leaving: undefined }));
  let turns = 0;
  let dir = car.dir;
  for (let i = 0; i < 600 && traffic.cars.includes(car); i++) {
    traffic.step(0.05);
    if (car.dir !== dir) turns++;
    dir = car.dir;
  }
  assert.ok(turns <= 1, `turned ${turns} times`);
});

test("a driver checks the lane after a planned turn across a short link", () => {
  const net = buildNetwork([
    feature([[-150, 0], [-8, 0]], { oneway: 1 }),
    feature([[-8, 0], [0, 0]], { oneway: 1 }),
    feature([[0, 0], [150, 0]], { oneway: 1 }),
    feature([[0, 0], [0, 150]], { oneway: 1 }),
  ]);
  const [approach, link, straight, turn] = net.roads;
  const speed = (queue: typeof turn) => {
    const traffic = new Traffic(() => 0.25);
    traffic.setNetwork(net, region);
    const car = { ...traffic.cars[0], kind: "hatchback" as const, len: 4.3, speedFactor: 1, dir: 1 as const, lane: 1 as const, offset: 0 };
    const driver = {
      ...car, road: approach, s: approach.length - 7, v: 6,
      next: { road: link, i: 0, dir: 1 as const, lane: 1 as const, dot: 1,
        then: { road: turn, i: 0, dir: 1 as const, lane: 1 as const, dot: 0 } },
    };
    traffic.cars = [driver, { ...car, id: driver.id + 1, road: queue, s: 3, v: 0, next: null }];
    traffic.step(0.05);
    return driver.v;
  };
  assert.ok(speed(turn) < speed(straight), "only the queue on the chosen exit should slow the car");
});

test("a driver sees a vehicle across a tile boundary even when the two roads use different scales", () => {
  const net = buildNetwork([
    feature([[-150, 0], [150, 0]], { oneway: 1 }),
    feature([[-150, 20], [150, 20]], { oneway: 1 }),
  ]);
  const [road, other] = net.roads;
  // Bring the parallel roads alongside after building so no junction joins them.
  other.ys.set(road.ys);
  other.perM *= 1.00008;
  const traffic = new Traffic(() => 0.25);
  traffic.setNetwork(net, region);
  const driver = { ...traffic.cars[0], road, s: 100, v: 1, len: 4.3, offset: 0, kind: "hatchback" as const, next: null };
  traffic.cars = [driver, { ...driver, id: driver.id + 1, road: other, s: 104.6, v: 0 }];
  traffic.step(0.05);
  assert.ok(driver.v < 1, "the driver should brake for the other vehicle");
});
