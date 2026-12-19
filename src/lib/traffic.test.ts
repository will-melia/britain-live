import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, clipToRect, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { carPose, Traffic, type Pose } from "./trafficSim.ts";

const Z = 14;
const tileOf = (lon: number, lat: number) => ({
  z: Z,
  x: Math.floor(mercX(lon) * 2 ** Z),
  y: Math.floor(mercY(lat) * 2 ** Z),
});
// A short road heading east in central London, about 550 m long.
const lat = 51.5;
const road = (lon0: number, lon1: number, over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "minor",
  oneway: 0,
  ramp: 0,
  coords: [[lon0, lat], [lon1, lat]],
  tile: tileOf(lon0, lat),
  ...over,
});
const seeded = () => {
  let a = 12345;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const region = { x: mercX(-0.1), y: mercY(lat), radiusM: 2000 };

test("clipToRect keeps only the part inside the tile", () => {
  const r = { x0: 0, x1: 1, y0: 0, y1: 1 };
  assert.deepEqual(clipToRect([[-1, 0.5], [2, 0.5]], r), [[[0, 0.5], [1, 0.5]]]);
  assert.deepEqual(clipToRect([[2, 2], [3, 3]], r), []);
  // Leaves and re-enters: two pieces.
  assert.equal(clipToRect([[0.5, 0.5], [2, 0.5], [2, 0.2], [0.5, 0.2]], r).length, 2);
});

test("buildNetwork drops tunnels and private roads, and joins roads that meet", () => {
  const net = buildNetwork([
    road(-0.1, -0.095),
    road(-0.095, -0.09),
    road(-0.1, -0.095, { brunnel: "tunnel" }),
    road(-0.1, -0.095, { access: "private" }),
    road(-0.1, -0.095, { cls: "path" }),
  ]);
  assert.equal(net.roads.length, 2);
  const [a, b] = net.roads;
  const joint = [...net.nodes.values()].find((refs) => refs.length === 2);
  assert.ok(joint);
  assert.deepEqual(new Set(joint.map((r) => r.road)), new Set([a, b]));
});

test("cars keep to the left of the way they are heading", () => {
  const net = buildNetwork([road(-0.1, -0.09)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  assert.ok(t.cars.length > 0);
  const p: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };
  const lineY = mercY(lat);
  let east = 0;
  let west = 0;
  for (const car of t.cars) {
    carPose(car, p);
    car.offset = car.road.width / 4;
    carPose(car, p);
    if (car.dir === 1) {
      east++;
      assert.ok(p.fx > 0.99);
      assert.ok(p.y < lineY, "heading east, left is north (smaller y)");
    } else {
      west++;
      assert.ok(p.fx < -0.99);
      assert.ok(p.y > lineY, "heading west, left is south (larger y)");
    }
  }
  assert.ok(east > 0 && west > 0, "both directions are used");
});

test("a car running off the end carries on along the next road", () => {
  const net = buildNetwork([road(-0.1, -0.095, { oneway: 1 }), road(-0.095, -0.09, { oneway: 1 })]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const first = net.roads[0];
  const car = t.cars.find((c) => c.road === first);
  assert.ok(car);
  car.s = first.length - 0.1;
  car.v = 10;
  t.step(0.5);
  assert.equal(car.road, net.roads[1]);
  assert.equal(car.dir, 1);
  assert.ok(car.s > 0);
});

test("a car at a dead end turns round on a two-way road and leaves a one-way one", () => {
  const two = buildNetwork([road(-0.1, -0.095)]);
  const t = new Traffic(seeded());
  t.setNetwork(two, region);
  const car = t.cars[0];
  car.dir = 1;
  car.s = car.road.length - 0.1;
  car.v = 10;
  t.step(0.5);
  assert.equal(car.dir, -1);
  assert.ok(t.cars.includes(car));

  const one = buildNetwork([road(-0.1, -0.095, { oneway: 1 })]);
  const u = new Traffic(seeded());
  u.setNetwork(one, region);
  const c = u.cars[0];
  c.s = c.road.length - 0.1;
  c.v = 10;
  u.step(0.5);
  assert.ok(!u.cars.includes(c));
});

test("cars queue behind a slower one instead of driving through it", () => {
  const net = buildNetwork([road(-0.1, -0.09, { oneway: 1, cls: "tertiary" })]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  t.cars.length = 2;
  const [lead, back] = t.cars;
  lead.s = 300;
  lead.speedFactor = 0.2;
  lead.v = 2;
  back.s = 280;
  back.speedFactor = 1.1;
  back.v = 13;
  for (const c of t.cars) c.lane = 1;
  for (let i = 0; i < 400; i++) {
    t.step(0.05);
    assert.ok(lead.s - back.s > (lead.len + back.len) / 2, `overlap at step ${i}`);
    if (lead.road !== back.road) break;
  }
});

test("cars stay put when the map redraws a road with a different tile", () => {
  const a = buildNetwork([road(-0.1, -0.09)]);
  const t = new Traffic(seeded());
  t.setNetwork(a, region);
  const before = t.cars.map((c) => ({ id: c.id, ...carPose(c, { x: 0, y: 0, fx: 0, fy: 0, scale: 0 }) }));
  assert.ok(before.length > 3);
  // The same road, but split in two pieces with other ids, as a tile at another zoom would give it.
  const b = buildNetwork([road(-0.1, -0.095, { tile: { ...tileOf(-0.1, lat), x: tileOf(-0.1, lat).x - 1 } }), road(-0.095, -0.09)]);
  t.setNetwork(b, region);
  const after = new Map(t.cars.map((c) => [c.id, carPose(c, { x: 0, y: 0, fx: 0, fy: 0, scale: 0 })]));
  for (const p of before) {
    const q = after.get(p.id);
    if (!q) continue; // the clipped piece may have been outside the new tile
    assert.ok(Math.hypot(q.x - p.x, q.y - p.y) < 1e-8 * 30, "no more than a few metres off, and with the jump faded");
  }
  assert.ok(after.size >= before.length * 0.5, "most cars survive");
});

test("turning a corner does not make the car jump sideways", () => {
  const north = (lon: number, lat0: number, lat1: number): RoadFeature => ({
    cls: "minor", oneway: 1, ramp: 0, coords: [[lon, lat0], [lon, lat1]], tile: tileOf(lon, lat0),
  });
  const net = buildNetwork([road(-0.1, -0.095, { oneway: 1 }), north(-0.095, lat, lat + 0.003)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const car = t.cars.find((c) => c.road === net.roads[0])!;
  car.s = car.road.length - 0.5;
  car.v = 5;
  const p: Pose = { x: 0, y: 0, fx: 0, fy: 0, scale: 0 };
  carPose(car, p, 0.02);
  const x0 = p.x;
  const y0 = p.y;
  t.step(0.2); // takes the corner
  assert.equal(car.road, net.roads[1]);
  carPose(car, p, 0.2);
  const moved = Math.hypot(p.x - x0, p.y - y0) / car.road.perM;
  assert.ok(moved < 3, `moved ${moved.toFixed(1)} m in 0.2 s at 5 m/s`);
});

test("a finer tile replaces the coarser one under it, so roads are not doubled", () => {
  const coarse = tileOf(-0.1, lat);
  const parent = { z: coarse.z - 2, x: coarse.x >> 2, y: coarse.y >> 2 };
  const line = (tile: typeof coarse): RoadFeature => ({ cls: "minor", oneway: 0, ramp: 0, coords: [[-0.12, lat], [-0.08, lat]], tile });
  const alone = buildNetwork([line(parent)]);
  const both = buildNetwork([line(parent), line(coarse)]);
  const len = (n: ReturnType<typeof buildNetwork>) => n.roads.reduce((a, r) => a + r.length, 0);
  assert.ok(len(both) > 0);
  // The same stretch of ground is covered once: a little more than the parent alone, never twice over.
  assert.ok(Math.abs(len(both) - len(alone)) < 5, `${len(both)} vs ${len(alone)}`);
});
