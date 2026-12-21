import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, buildTileRoads, clipToRect, joinTiles, mercX, mercY, refsAt, type RoadFeature } from "./trafficNetwork.ts";
import {
  BRAKE_OFF_MS2,
  BRAKE_ON_MS2,
  brakeOn,
  carPose,
  easeBrake,
  lampLevels,
  laneOffset,
  pickKind,
  Traffic,
  VEHICLE_KINDS,
  VEHICLES,
  type Car,
  type Pose,
  type VehicleKind,
} from "./trafficSim.ts";
import { isEmergency } from "./trafficRoadUsers.ts";

const Z = 14;
const tileOf = (lon: number, lat: number) => ({
  z: Z,
  x: Math.floor(mercX(lon) * 2 ** Z),
  y: Math.floor(mercY(lat) * 2 ** Z),
});
// A short road heading east, about 550 m long, in the Surrey countryside (central London would be 20 mph).
const lat = 51.2;
const road = (lon0: number, lon1: number, over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "minor",
  oneway: 0,
  ramp: 0,
  coords: [[lon0, lat], [lon1, lat]],
  tile: tileOf(lon0, lat),
  ...over,
});
const north = (lon: number, lat0: number, lat1: number, over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "minor",
  oneway: 1,
  ramp: 0,
  coords: [[lon, lat0], [lon, lat1]],
  tile: tileOf(lon, lat0),
  ...over,
});
const seeded = () => {
  let a = 12345;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const region = { x: mercX(-0.1), y: mercY(lat), radiusM: 2000 };
const newPose = (): Pose => ({ x: 0, y: 0, fx: 0, fy: 0, scale: 0 });
// Only these cars: drop the rest the fill made.
const keepOnly = (t: Traffic, ...cars: Car[]) => {
  t.cars.length = 0;
  t.cars.push(...cars);
};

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

test("a side road that stops on the main road's line, between its points, is joined to it", () => {
  // The side road ends 0.4 m short of the main road, mid-way along it: tiles drop the shared point like this.
  const gap = 0.4 / 111320;
  const net = buildNetwork([road(-0.1, -0.09), north(-0.095, lat - 0.002, lat - gap)]);
  const side = net.roads.find((r) => r.cls === "minor" && r.oneway === 1)!;
  const end = side.xs.length - 1;
  const refs = refsAt(net, side.xs[end], side.ys[end]).filter((r) => r.road !== side);
  assert.equal(refs.length, 1, "the side road's end is now a point of the main road");
  // Ends well away from any road stay dead ends.
  const lonely = buildNetwork([road(-0.1, -0.09), north(-0.095, lat - 0.002, lat - 0.0005)]);
  const s2 = lonely.roads.find((r) => r.oneway === 1)!;
  assert.equal(refsAt(lonely, s2.xs[1], s2.ys[1]).filter((r) => r.road !== s2).length, 0);
});

test("a junction the tiles split in two (roads in end at one point, roads on start 1.8 m away) is joined", () => {
  // Two one-way roads come in and meet at P; two one-way roads go on from Q, 1.8 m east of P. Each group is
  // joined within itself, so only the split-junction pass can join them.
  const px = -0.095;
  const qx = px + 1.8 / (111320 * Math.cos((lat * Math.PI) / 180));
  const net = buildNetwork([
    road(-0.1, px, { oneway: 1 }), // in from the west
    north(px, lat - 0.002, lat), // in from the south
    road(qx, -0.09, { oneway: 1 }), // on to the east
    north(qx, lat, lat + 0.002), // on to the north
  ]);
  const west = net.roads.find((r) => r.xs[0] < mercX(-0.099))!;
  const end = west.xs.length - 1;
  const on = refsAt(net, west.xs[end], west.ys[end]).filter((r) => r.road !== west);
  assert.equal(on.length, 3, "the west road's end now meets the other three");
  // The meeting point is between P and Q, so no road moved more than half the gap.
  assert.ok(Math.abs(west.xs[end] - (mercX(px) + mercX(qx)) / 2) < 1e-12);
  // A car on it drives on instead of stopping at a dead end.
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const car = t.cars.find((c) => c.road === west) ?? t.cars[0];
  keepOnly(t, car);
  Object.assign(car, { road: west, dir: 1, s: west.length - 20, v: 8, next: undefined, prev: undefined });
  for (let i = 0; i < 100 && car.road === west; i++) t.step(0.05);
  assert.notEqual(car.road, west, "left the west road");
  assert.ok(t.cars.includes(car));
  // Ends 5 m apart are separate places, and stay apart.
  const far = px + 5 / (111320 * Math.cos((lat * Math.PI) / 180));
  const apart = buildNetwork([road(-0.1, px, { oneway: 1 }), north(px, lat - 0.002, lat), road(far, -0.09, { oneway: 1 }), north(far, lat, lat + 0.002)]);
  const w2 = apart.roads.find((r) => r.xs[0] < mercX(-0.099))!;
  assert.equal(refsAt(apart, w2.xs[w2.xs.length - 1], w2.ys[w2.ys.length - 1]).filter((r) => r.road !== w2).length, 1);
});

test("cars hardly ever turn into a one-way road that leads nowhere, and one stuck there shrinks away", () => {
  // A junction: straight on is a one-way stub that ends with no way out, the side road goes on.
  const net = buildNetwork([
    road(-0.1, -0.095, { oneway: 1 }),
    road(-0.095, -0.0945, { oneway: 1 }), // the stub: straight on, so it would be the usual pick
    north(-0.095, lat, lat + 0.003, { oneway: 0 }), // a left turn, two-way, onwards
  ]);
  const main = net.roads.find((r) => r.xs[0] < mercX(-0.099))!;
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  let stub = 0;
  for (let k = 0; k < 200; k++) {
    const car = t.cars[0];
    keepOnly(t, car);
    Object.assign(car, { road: main, dir: 1, s: 10, next: undefined });
    t.step(0.01);
    if (car.next && car.next.road.length < 50) stub++;
  }
  assert.ok(stub < 30, `took the dead-end stub ${stub} times in 200`);

  // One that does reach the end pulls up, then shrinks to nothing before it goes: it never just vanishes.
  const s = net.roads.find((r) => r.length < 50)!;
  const c = t.cars[0];
  keepOnly(t, c);
  Object.assign(c, { road: s, dir: 1, s: 5, v: 4, next: undefined, prev: undefined, jx: 0, jy: 0 });
  const p = newPose();
  let lastScale = 1;
  let shrank = false;
  for (let i = 0; i < 400 && t.cars.includes(c); i++) {
    t.step(0.05);
    carPose(c, p, 0.05);
    assert.ok(p.scale <= lastScale + 1e-9, "only ever shrinks");
    if (p.scale < 1) shrank = true;
    lastScale = p.scale;
  }
  assert.ok(!t.cars.includes(c), "gone in the end");
  assert.ok(shrank && lastScale < 0.2, "shrank away before it went");
});

test("two roads that cross with no shared point get one there, unless one is a bridge", () => {
  // An east-west road and a north-south road crossing mid-segment: neither has a point at the crossing.
  const ew = road(-0.1, -0.09);
  const ns = north(-0.095, lat - 0.002, lat + 0.002, { oneway: 0 });
  const net = buildNetwork([ew, ns]);
  const refs = refsAt(net, mercX(-0.095), mercY(lat));
  assert.equal(new Set(refs.map((r) => r.road)).size, 2, "both roads have a point at the crossing");
  const bridged = buildNetwork([ew, { ...ns, brunnel: "bridge" }]);
  assert.equal(refsAt(bridged, mercX(-0.095), mercY(lat)).length, 0, "a bridge passes over without a junction");
});

test("a wide one-way road with the other carriageway alongside gets one lane, so the two never overlap", () => {
  const m = 1 / 111320;
  const eastbound = road(-0.1, -0.09, { oneway: 1, cls: "primary" });
  const westbound = { ...road(-0.1, -0.09, { oneway: -1, cls: "primary" }), coords: [[-0.1, lat + 7 * m], [-0.09, lat + 7 * m]] as [number, number][] };
  const paired = buildNetwork([eastbound, westbound]);
  for (const r of paired.roads) assert.ok(r.width < 11, "one lane each");
  // On its own (no carriageway alongside) a wide one-way road keeps two lanes.
  const alone = buildNetwork([eastbound]);
  assert.ok(alone.roads[0].width >= 11);
});

test("cars keep to the left of the way they are heading", () => {
  const net = buildNetwork([road(-0.1, -0.09)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  assert.ok(t.cars.length > 0);
  const p = newPose();
  const lineY = mercY(lat);
  let east = 0;
  let west = 0;
  for (const car of t.cars) {
    if (car.s < 5 || car.s > car.road.length - 5) continue; // ends turn round, so heading is mixed there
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
  keepOnly(t, car);
  car.s = first.length - 0.1;
  car.v = 10;
  t.step(0.5);
  assert.equal(car.road, net.roads[1]);
  assert.equal(car.dir, 1);
  assert.ok(car.s > 0);
});

test("at a dead end a car pulls up, then turns round on a two-way road and leaves a one-way one", () => {
  const two = buildNetwork([road(-0.1, -0.095)]);
  const t = new Traffic(seeded());
  t.setNetwork(two, region);
  const car = t.cars[0];
  keepOnly(t, car);
  car.dir = 1;
  car.next = undefined;
  car.s = car.road.length - 60;
  car.v = 10;
  let maxV = 0;
  for (let i = 0; i < 400 && car.dir === 1; i++) {
    t.step(0.05);
    if (car.dir === 1) {
      assert.ok(car.s <= car.road.length, "never past the end");
      maxV = Math.max(maxV, car.v);
    }
  }
  assert.equal(car.dir, -1, "turned round");
  assert.ok(t.cars.includes(car));

  const one = buildNetwork([road(-0.1, -0.095, { oneway: 1 })]);
  const u = new Traffic(seeded());
  u.setNetwork(one, region);
  const c = u.cars[0];
  keepOnly(u, c);
  c.s = c.road.length - 30;
  c.v = 8;
  for (let i = 0; i < 400 && u.cars.includes(c); i++) u.step(0.05);
  assert.ok(!u.cars.includes(c));
});

test("cars queue behind a slower one instead of driving through it", () => {
  const net = buildNetwork([road(-0.1, -0.09, { oneway: 1, cls: "tertiary" })]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const [lead, back] = t.cars;
  keepOnly(t, lead, back);
  lead.s = 300;
  lead.speedFactor = 0.2;
  lead.v = 2;
  back.s = 280;
  back.speedFactor = 1.1;
  back.v = 13;
  for (let i = 0; i < 400; i++) {
    t.step(0.05);
    if (lead.road !== back.road) break;
    assert.ok(lead.s - back.s > (lead.len + back.len) / 2, `overlap at step ${i}`);
  }
});

test("cars see the queue on the road ahead, so they do not drive through it at a join", () => {
  const net = buildNetwork([road(-0.1, -0.095, { oneway: 1 }), road(-0.095, -0.09, { oneway: 1 })]);
  const [a, b] = net.roads;
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const [stopped, coming] = t.cars;
  keepOnly(t, stopped, coming);
  Object.assign(stopped, { road: b, s: 3, dir: 1, v: 0, speedFactor: 0.0001, next: undefined, prev: undefined });
  Object.assign(coming, { road: a, s: a.length - 30, dir: 1, v: 11, speedFactor: 1, next: undefined, prev: undefined });
  for (let i = 0; i < 300; i++) {
    t.step(0.05);
    const gap = coming.road === b ? stopped.s - coming.s : a.length - coming.s + stopped.s;
    assert.ok(gap > (stopped.len + coming.len) / 2, `ran into the stopped car at step ${i}`);
  }
});

test("turning a corner does not make the car jump sideways or snap round", () => {
  const net = buildNetwork([road(-0.1, -0.095, { oneway: 1 }), north(-0.095, lat, lat + 0.003)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const car = t.cars.find((c) => c.road === net.roads[0])!;
  keepOnly(t, car);
  car.s = car.road.length - 15;
  car.v = 5;
  car.next = undefined;
  const p = newPose();
  carPose(car, p, 0.02);
  let x = p.x;
  let y = p.y;
  let heading = Math.atan2(p.fy, p.fx);
  for (let i = 0; i < 360; i++) {
    t.step(1 / 60);
    carPose(car, p, 1 / 60);
    const moved = Math.hypot(p.x - x, p.y - y) / car.road.perM;
    assert.ok(moved < 0.5, `moved ${moved.toFixed(2)} m in one frame at about 5 m/s`);
    const h = Math.atan2(p.fy, p.fx);
    let turn = Math.abs(h - heading);
    if (turn > Math.PI) turn = 2 * Math.PI - turn;
    assert.ok(turn < 0.2, `turned ${turn.toFixed(2)} rad in one frame`);
    x = p.x;
    y = p.y;
    heading = h;
  }
  assert.equal(car.road, net.roads[1], "took the corner");
});

test("cars stay on their roads when a neighbouring tile arrives", () => {
  const here = road(-0.1, -0.095);
  const tile = buildTileRoads(here.tile, [here]);
  const t = new Traffic(seeded());
  t.setNetwork(joinTiles([tile]), region);
  const before = new Map(t.cars.map((c) => [c.id, c.road]));
  assert.ok(before.size > 0);
  const there = north(-0.0975, lat + 0.02, lat + 0.03);
  t.setNetwork(joinTiles([tile, buildTileRoads(there.tile, [there])]), region);
  for (const c of t.cars) if (before.has(c.id)) assert.equal(c.road, before.get(c.id));
  assert.ok([...before.keys()].every((id) => t.cars.some((c) => c.id === id)), "no car dropped");
});

test("once the view is full, new cars only appear where the layer allows (off screen)", () => {
  const net = buildNetwork([road(-0.1, -0.09)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region, () => false);
  const full = t.cars.length;
  assert.ok(full > 0, "the first fill goes anywhere");
  t.cars.splice(0, Math.floor(full / 3));
  const left = t.cars.length;
  t.maintain(region, () => false);
  assert.equal(t.cars.length, left, "nowhere allowed: no new cars");
  t.maintain(region, () => true);
  assert.ok(t.cars.length > left, "topped up where allowed");
});

test("a cell built from the smaller tiles that make it up has the same roads as one built from a bigger tile", () => {
  const cell = tileOf(-0.1, lat);
  const n = 2 ** Z;
  // A road straight across the cell, from edge to edge.
  const coords: [number, number][] = [[(cell.x - 0.5) / n * 360 - 180, lat], [(cell.x + 1.5) / n * 360 - 180, lat]];
  const line = (tile: typeof cell): RoadFeature => ({ cls: "minor", oneway: 0, ramp: 0, coords, tile });
  const fromParent = buildTileRoads(cell, [line({ z: Z - 1, x: cell.x >> 1, y: cell.y >> 1 })]);
  const kids = [0, 1].flatMap((dx) => [0, 1].map((dy) => line({ z: Z + 1, x: cell.x * 2 + dx, y: cell.y * 2 + dy })));
  const fromKids = buildTileRoads(cell, kids);
  const len = (roads: typeof fromParent) => roads.reduce((a, r) => a + r.length, 0);
  assert.ok(Math.abs(len(fromParent) - len(fromKids)) < 0.01, `${len(fromParent)} vs ${len(fromKids)}`);
  // The pieces from the two halves meet, so a car can drive straight through.
  const net = joinTiles([fromKids]);
  const joined = [...net.nodes.values()].some((refs) => new Set(refs.map((r) => r.road)).size === 2);
  assert.ok(fromKids.length === 1 || joined);
});

// How many of each kind pickKind gives on a road class, over an even sweep of random numbers.
const mixOn = (cls: string, n = 20000) => {
  const counts = Object.fromEntries(VEHICLE_KINDS.map((k) => [k, 0])) as Record<VehicleKind, number>;
  for (let i = 0; i < n; i++) counts[pickKind(cls, (i + 0.5) / n)]++;
  return counts;
};

test("the vehicle mix follows the road class", () => {
  for (const cls of ["service", "minor"]) {
    const m = mixOn(cls);
    assert.equal(m.bus, 0, `no buses on ${cls} roads`);
    assert.equal(m.lorry, 0, `no lorries on ${cls} roads`);
    assert.ok(m.van > m.motorbike, "vans are more common than motorbikes");
    assert.ok(m.motorbike > 0, "a few motorbikes");
  }
  const service = mixOn("service");
  const motorway = mixOn("motorway");
  const secondary = mixOn("secondary");
  assert.ok(service.van / 20000 > 0.25, "vans are common on service roads");
  assert.ok(motorway.lorry / 20000 > 0.12, "lorries are common on the motorway");
  assert.ok(motorway.lorry > secondary.lorry && secondary.lorry > mixOn("tertiary").lorry);
  assert.ok(secondary.bus > 0 && mixOn("primary").bus > 0 && mixOn("trunk").bus > 0 && motorway.bus > 0);
  for (const cls of ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"]) {
    const m = mixOn(cls);
    assert.ok(m.hatchback > m.saloon, `${cls}: hatchbacks are the commonest`);
    assert.ok(m.motorbike / 20000 < 0.1, `${cls}: motorbikes are few`);
  }
  assert.ok(VEHICLE_KINDS.every((k) => mixOn("tertiary")[k] > 0 || k === "bus" || k === "lorry"));
});

// Many parallel roads of one class, side by side, so a fill has enough vehicles to count.
const parallel = (n: number, over: Partial<RoadFeature>) =>
  buildNetwork(
    Array.from({ length: n }, (_, k) => {
      const y = lat + k * 0.0003;
      return { ...road(-0.1, -0.09, over), coords: [[-0.1, y], [-0.09, y]] as [number, number][] };
    }),
  );

test("a fill spawns vehicles of the mix for its road: only small ones on a service road, big ones on a trunk road", () => {
  const a = new Traffic(seeded());
  a.setNetwork(parallel(20, { cls: "service" }), region);
  assert.ok(a.cars.length > 30, `${a.cars.length} vehicles`);
  assert.ok(a.cars.every((c) => c.kind !== "bus" && c.kind !== "lorry"));
  assert.ok(a.cars.some((c) => c.kind === "van"));

  const b = new Traffic(seeded());
  const trunk = parallel(30, { cls: "trunk", oneway: 1 });
  // Buses keep to roads with bus stops, so give these some.
  for (const r of trunk.roads) r.stops = [{ id: r.n, s: r.length / 2, dir: 1, side: 1, x: r.xs[0], y: r.ys[0], fx: 1, fy: 0 }];
  b.setNetwork(trunk, region);
  const kinds = new Set(b.cars.map((c) => c.kind));
  assert.ok(b.cars.length > 100, `${b.cars.length} vehicles`);
  // Every kind of motor vehicle, but no cyclists (and emergency vehicles are too rare to count on).
  for (const k of VEHICLE_KINDS) if (k !== "cyclist" && !isEmergency(k)) assert.ok(kinds.has(k), `a ${k} on the trunk road`);
  // Each vehicle's own length and speed come from its kind.
  for (const c of b.cars) {
    const spec = VEHICLES[c.kind];
    assert.ok(c.len >= spec.length * spec.lenVar[0] - 1e-9 && c.len <= spec.length * spec.lenVar[1] + 1e-9);
    assert.ok(c.speedFactor >= spec.speed[0] - 1e-9 && c.speedFactor <= spec.speed[1] + 1e-9);
  }
});

test("each kind is sized and tuned like what it is", () => {
  const v = VEHICLES;
  assert.ok(v.motorbike.length < v.hatchback.length && v.hatchback.length < v.saloon.length);
  assert.ok(v.saloon.length < v.van.length && v.van.length < v.bus.length && v.van.length < v.lorry.length);
  assert.ok(v.motorbike.width < v.hatchback.width && v.hatchback.width < v.van.width && v.van.width < v.bus.width);
  // Heavy vehicles accelerate slowly, keep a longer gap and are not faster than cars.
  assert.ok(v.lorry.accel < v.bus.accel && v.bus.accel < v.hatchback.accel && v.hatchback.accel < v.motorbike.accel);
  assert.ok(v.lorry.headway > v.hatchback.headway && v.lorry.minGap > v.hatchback.minGap);
  assert.ok(v.lorry.speed[1] < v.hatchback.speed[1] && v.bus.speed[1] < v.hatchback.speed[1]);
});

test("wide vehicles keep clear of the centre line on two-way roads, and stay on the left", () => {
  for (const cls of ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"]) {
    const net = buildNetwork([road(-0.1, -0.09, { cls })]);
    const r = net.roads[0];
    for (const kind of VEHICLE_KINDS) {
      const w = VEHICLES[kind].width;
      const o = laneOffset(r, 1, w);
      assert.ok(o - w / 2 >= 0.1 - 1e-9, `${kind} on ${cls}: inner side ${(o - w / 2).toFixed(2)} m from the centre line`);
      if (r.width >= 7) assert.ok(o + w / 2 <= r.width / 2 + 1e-9, `${kind} on ${cls}: inside the kerb`);
      assert.ok(o > 0, "left of the line");
    }
  }
  // A bus on a 7 m road still sits in the middle of its lane; a van on a 4 m one moves over a little.
  const minor = buildNetwork([road(-0.1, -0.09)]).roads[0];
  assert.equal(laneOffset(minor, 1, VEHICLES.bus.width), minor.width / 4);
  const service = buildNetwork([road(-0.1, -0.09, { cls: "service" })]).roads[0];
  assert.ok(laneOffset(service, 1, VEHICLES.van.width) > service.width / 4);
  // Other roads are as before.
  assert.equal(laneOffset(minor, 1), minor.width / 4);
  const wide = buildNetwork([road(-0.1, -0.09, { cls: "primary", oneway: 1 })]).roads[0];
  assert.equal(laneOffset(wide, -1, 2.5), (-1 * wide.width) / 4);
  const narrow = buildNetwork([road(-0.1, -0.09, { oneway: 1 })]).roads[0];
  assert.equal(laneOffset(narrow, 1, 2.5), 0);
});

test("a spawned vehicle sits in its lane for its width, and drives on the left", () => {
  const net = buildNetwork([road(-0.1, -0.09, { cls: "service" })]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const p = newPose();
  const lineY = mercY(lat);
  for (const car of t.cars) {
    if (car.s < 5 || car.s > car.road.length - 5) continue;
    carPose(car, p);
    const side = (car.dir === 1 ? lineY - p.y : p.y - lineY) / car.road.perM; // metres left of the line
    assert.ok(side - VEHICLES[car.kind].width / 2 >= 0.1 - 1e-6, `${car.kind} overlaps the centre line`);
  }
});

// A standing queue: the car at the front is stopped for good, the rest drive up behind it.
function queueOf(kinds: VehicleKind[], gapM = 60, startV = 12) {
  const net = buildNetwork([road(-0.1, -0.09, { oneway: 1, cls: "tertiary" })]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const base = t.cars[0];
  const cars = kinds.map((kind, i): Car => {
    const spec = VEHICLES[kind];
    return {
      ...base,
      id: 1000 + i,
      kind,
      len: spec.length,
      s: 400 - i * gapM,
      v: i ? startV : 0,
      speedFactor: i ? 1.1 : 0.0001,
      lane: 1,
      offset: 0,
      next: undefined,
      prev: undefined,
      jx: 0,
      jy: 0,
      wait: 0,
    };
  });
  keepOnly(t, ...cars);
  return { t, cars };
}

test("a follower stops a length-aware distance behind: longer vehicles take more road, heavy ones keep more gap", () => {
  const settle = (lead: VehicleKind, follower: VehicleKind) => {
    const { t, cars } = queueOf([lead, follower], 60, 12);
    const [a, b] = cars;
    for (let i = 0; i < 1200; i++) {
      t.step(0.05);
      a.s = 400; // the lead stays put
      a.v = 0;
    }
    assert.ok(b.v < 0.05, "the follower stopped");
    const bumper = a.s - b.s - (a.len + b.len) / 2;
    assert.ok(bumper > 0, `${follower} behind ${lead} overlaps`);
    return { centre: a.s - b.s, bumper };
  };
  const behindBus = settle("bus", "hatchback");
  const behindBike = settle("motorbike", "hatchback");
  assert.ok(behindBus.centre > behindBike.centre + 4, "a bus takes more road than a motorbike");
  // The bumper gap at a standstill is about the follower's own minimum gap, whatever the one in front is.
  for (const kind of VEHICLE_KINDS) {
    const f = settle("hatchback", kind);
    assert.ok(Math.abs(f.bumper - VEHICLES[kind].minGap) < 1.2, `${kind}: stopped ${f.bumper.toFixed(2)} m from the bumper`);
  }
  assert.ok(settle("hatchback", "lorry").bumper > settle("hatchback", "motorbike").bumper);
});

test("a lorry takes longer to get going than a hatchback, a motorbike less", () => {
  const speedAfter = (kind: VehicleKind) => {
    const { t, cars } = queueOf([kind]);
    cars[0].v = 0;
    cars[0].speedFactor = 1;
    for (let i = 0; i < 100; i++) t.step(0.05); // 5 s from rest
    return cars[0].v;
  };
  assert.ok(speedAfter("lorry") < speedAfter("hatchback"));
  assert.ok(speedAfter("hatchback") < speedAfter("motorbike"));
});

test("a queue of mixed vehicles never overlaps", () => {
  const kinds: VehicleKind[] = ["lorry", "motorbike", "bus", "hatchback", "van", "saloon", "motorbike", "lorry", "saloon", "bus", "van", "hatchback"];
  const { t, cars } = queueOf(kinds, 30, 13);
  for (let i = 0; i < 1500; i++) {
    t.step(0.05);
    cars[0].s = 400; // the lead stays put
    cars[0].v = 0;
    for (let k = 1; k < cars.length; k++) {
      const front = cars[k - 1];
      const back = cars[k];
      if (front.road !== back.road) continue;
      const bumper = front.s - back.s - (front.len + back.len) / 2;
      assert.ok(bumper > 0, `${back.kind} ${k} hit the ${front.kind} ahead at step ${i} (${bumper.toFixed(2)} m)`);
    }
  }
  assert.ok(cars.slice(1).every((c) => c.v < 0.1), "all stopped behind the blocked lead");
  // And all in one line, in order.
  for (let k = 1; k < cars.length; k++) assert.ok(cars[k - 1].s > cars[k].s);
});

test("a long vehicle waits for room before it pulls out at a dead end turn, using its real length", () => {
  const net = buildNetwork([road(-0.1, -0.095)]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const [bus, other] = t.cars;
  keepOnly(t, bus, other);
  Object.assign(bus, { kind: "bus", len: VEHICLES.bus.length, dir: 1, next: undefined, prev: undefined, v: 0, lane: 1, s: bus.road.length - 8 });
  // A hatchback just behind the bus's turning point, in the lane it would turn into (the other direction).
  Object.assign(other, { kind: "hatchback", len: VEHICLES.hatchback.length, dir: -1, next: undefined, prev: undefined, v: 0, lane: 1, s: bus.s - 7, speedFactor: 0.0001 });
  for (let i = 0; i < 80; i++) t.step(0.05);
  assert.equal(bus.dir, 1, "a 10 m bus does not turn round into a car 7 m away");
});

// A main road running east with a side road that ends on it half way along, 0.4 m short like the tiles do.
const tJunction = () => {
  const gap = 0.4 / 111320;
  const net = buildNetwork([
    road(-0.1, -0.09, { oneway: 1, cls: "tertiary" }),
    north(-0.095, lat - 0.002, lat - gap),
  ]);
  const main = net.roads.find((r) => r.cls === "tertiary")!;
  const side = net.roads.find((r) => r !== main)!;
  const entry = refsAt(net, side.xs[side.xs.length - 1], side.ys[side.ys.length - 1]).find((r) => r.road === main)!;
  return { net, main, side, entry: main.cum[entry.i] };
};
const place = (car: Car, road: Car["road"], s: number, v: number) =>
  Object.assign(car, { road, s, dir: 1 as const, lane: 1 as const, v, kind: "hatchback" as VehicleKind, speedFactor: 1, len: 4.3, next: undefined, prev: undefined, wait: 0, boxes: undefined, waiting: undefined, bus: undefined });

test("a car joining from a side road waits for traffic on the main road, then goes", () => {
  const { net, main, side, entry } = tJunction();
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const [waiter, passer] = t.cars;
  keepOnly(t, waiter, passer);
  // The main road car is 30 m short of the junction at 13 m/s: well inside the 2.5 s the side road car wants.
  place(waiter, side, side.length - 4, 0);
  place(passer, main, entry - 30, 13);
  let waited = 0;
  let joined = false;
  for (let i = 0; i < 600 && !joined; i++) {
    t.step(0.05);
    waited = Math.max(waited, waiter.wait);
    if (waiter.road === main) {
      joined = true;
      assert.ok(passer.s > entry, "the main road car went through first");
      assert.ok(passer.s - waiter.s > (passer.len + waiter.len) / 2, "and is clear of the car that pulled out");
    } else {
      assert.ok(passer.s < entry + passer.len || passer.road !== main || waiter.s < side.length, "waiting at the line");
    }
  }
  assert.ok(joined, "got out in the end");
});

test("the main road car is not slowed by a side road car that is waiting to join", () => {
  const { net, main, side, entry } = tJunction();
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const [waiter, passer] = t.cars;
  keepOnly(t, waiter, passer);
  place(waiter, side, side.length - 4, 0);
  place(passer, main, entry - 30, 13);
  for (let i = 0; i < 60; i++) {
    t.step(0.05);
    assert.ok(passer.v > 12, `main road car slowed to ${passer.v.toFixed(1)} m/s`);
  }
  assert.equal(waiter.road, side, "still waiting while the main road car passes");
});

test("after MAX_WAIT_S a side road car takes a smaller gap, so a steady stream cannot lock it out for good", () => {
  const { net, main, side, entry } = tJunction();
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const waiter = t.cars.find((c) => c.kind === "hatchback") ?? t.cars[0];
  // A stream of cars, copies of one car with their own ids.
  const stream = Array.from({ length: 10 }, (_, k) => ({ ...waiter, id: 1000 + k }));
  keepOnly(t, waiter, ...stream);
  place(waiter, side, side.length - 25, 5);
  // Cars 30 m apart at 13 m/s: closer than the 2.5 s gap a polite car wants, but a long way from touching.
  stream.forEach((c, k) => place(c, main, entry - 25 - 30 * k, 13));
  const last = stream[stream.length - 1];
  let maxWait = 0;
  let joinedAt = -1;
  for (let i = 0; i < 1200 && joinedAt < 0; i++) {
    t.step(0.05);
    maxWait = Math.max(maxWait, waiter.wait);
    if (waiter.road === main) joinedAt = i * 0.05;
  }
  assert.ok(joinedAt > 0, "got out in the end");
  assert.ok(maxWait > 8, `gave way for ${maxWait.toFixed(1)} s first (MAX_WAIT_S is 8)`);
  assert.ok(last.road !== main || last.s < entry, "joined while the stream was still passing, in a smaller gap");
  // Nobody drives through it afterwards: the stream stays behind it, braking, until it has pulled away.
  for (let i = 0; i < 400; i++) {
    t.step(0.05);
    for (const c of stream) {
      if (c.road === main && waiter.road === main && c.s < entry + 1) assert.ok(c.s < waiter.s, `car ${c.id} went through the one that pulled out`);
    }
  }
  assert.ok(waiter.road !== main || waiter.s > entry + 30, "and it drove away");
});

test("two roads merging into one take turns without overlapping", () => {
  // West road and south road both end at the same point; one road carries on east from it.
  const net = buildNetwork([
    road(-0.1, -0.095, { oneway: 1 }),
    north(-0.095, lat - 0.003, lat),
    road(-0.095, -0.09, { oneway: 1 }),
  ]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const westRoad = net.roads.find((r) => r.xs[0] < mercX(-0.0975) && r.ys[0] === mercY(lat) && r.oneway === 1 && r.xs[r.xs.length - 1] > r.xs[0])!;
  const southRoad = net.roads.find((r) => r.ys[0] > mercY(lat))!;
  const onward = net.roads.find((r) => r !== westRoad && r !== southRoad)!;
  const cars = Array.from({ length: 8 }, (_, k) => ({ ...t.cars[0], id: 2000 + k }));
  keepOnly(t, ...cars);
  // Cars at 15 m spacing on each approach, the south ones 7.5 m behind: they should come in one by one.
  const west = cars.slice(0, 4);
  const south = cars.slice(4);
  west.forEach((c, k) => place(c, westRoad, westRoad.length - 20 - 15 * k, 8));
  south.forEach((c, k) => place(c, southRoad, southRoad.length - 27.5 - 15 * k, 8));
  const order: string[] = [];
  const seen = new Set<Car>();
  for (let i = 0; i < 1200; i++) {
    t.step(0.05);
    for (const c of cars) {
      if (c.road === onward && !seen.has(c)) {
        seen.add(c);
        order.push(west.includes(c) ? "W" : "S");
      }
    }
    for (const a of cars) {
      for (const b of cars) {
        // Cars bunching up at the far dead end are not what this is about.
        if (a === b || a.road !== b.road || a.key !== b.key || a.s > a.road.length - 15) continue;
        assert.ok(Math.abs(a.s - b.s) > (a.len + b.len) / 2, `cars ${a.id} and ${b.id} overlap at step ${i}`);
      }
    }
  }
  assert.equal(order.length, 8, "every car got through");
  assert.equal(order.join(""), "WSWSWSWS", "the two lanes alternate");
});

// A crossroads: two roads cross at P (-0.095, lat). Each is one line passing through P, or, with split, two
// lines that end and start there.
const crossroads = (split: boolean, eastWest: Partial<RoadFeature> = {}) => {
  const p: [number, number] = [-0.095, lat];
  const ew = (coords: [number, number][]): RoadFeature => ({ cls: "minor", oneway: 1, ramp: 0, coords, tile: tileOf(-0.1, lat), ...eastWest });
  const ns = (coords: [number, number][]): RoadFeature => ({ cls: "minor", oneway: 1, ramp: 0, coords, tile: tileOf(-0.1, lat) });
  return buildNetwork(
    split
      ? [ew([[-0.1, lat], p]), ew([p, [-0.09, lat]]), ns([[-0.095, lat - 0.003], p]), ns([p, [-0.095, lat + 0.003]])]
      : [ew([[-0.1, lat], p, [-0.09, lat]]), ns([[-0.095, lat - 0.003], p, [-0.095, lat + 0.003]])],
  );
};
const hatch = (t: Traffic, id: number): Car => ({ ...t.cars[0], id, kind: "hatchback" as VehicleKind, offset: 0, boxes: undefined, waiting: undefined, boxWait: 0 });

for (const split of [false, true]) {
  test(`crossing streams take turns at a crossroads and never drive through each other (${split ? "roads end there" : "roads pass through"})`, () => {
    const net = crossroads(split);
    const t = new Traffic(seeded());
    t.setNetwork(net, region);
    const start = (r: (typeof net.roads)[number]) => r.xs[0] < mercX(-0.0999) || r.ys[0] > mercY(lat - 0.0029);
    const eastIn = net.roads.find((r) => r.ys[0] === mercY(lat) && start(r))!;
    const northIn = net.roads.find((r) => r.xs[0] === mercX(-0.095) && start(r))!;
    const pEast = refsAt(net, mercX(-0.095), mercY(lat)).find((r) => r.road === eastIn)!;
    const pNorth = refsAt(net, mercX(-0.095), mercY(lat)).find((r) => r.road === northIn)!;
    // Five cars on each, 20 m apart, the leaders timed to reach the crossing together.
    const east = Array.from({ length: 5 }, (_, k) => hatch(t, 3000 + k));
    const north = Array.from({ length: 5 }, (_, k) => hatch(t, 3100 + k));
    keepOnly(t, ...east, ...north);
    east.forEach((c, k) => place(c, eastIn, eastIn.cum[pEast.i] - 40 - 20 * k, 9));
    north.forEach((c, k) => place(c, northIn, northIn.cum[pNorth.i] - 40 - 20 * k, 9));
    const a = newPose();
    const b = newPose();
    const crossed = new Set<Car>();
    const past = (c: Car) => {
      const pa = carPose(c, a);
      return east.includes(c) ? pa.x > mercX(-0.095) + 4 * c.road.perM : pa.y < mercY(lat) - 4 * c.road.perM;
    };
    let closest = Infinity;
    for (let i = 0; i < 1200 && crossed.size < 10; i++) {
      t.step(0.05);
      for (const e of east)
        for (const n of north) {
          carPose(e, a);
          carPose(n, b);
          closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y) / e.road.perM);
        }
      for (const c of [...east, ...north]) if (past(c)) crossed.add(c);
    }
    // Two hatchbacks crossing at right angles touch once their middles are within about 3 m.
    assert.ok(closest > 3.2, `two crossing cars came within ${closest.toFixed(1)} m of each other`);
    assert.equal(crossed.size, 10, "every car got across");
  });
}

test("opposite streams on a two-way road keep flowing through a junction: they do not cross", () => {
  const net = crossroads(false, { oneway: 0, cls: "tertiary" });
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const mainRoad = net.roads.find((r) => r.cls === "tertiary")!;
  const pI = refsAt(net, mercX(-0.095), mercY(lat)).find((r) => r.road === mainRoad)!;
  const at = mainRoad.cum[pI.i];
  const eastbound = Array.from({ length: 3 }, (_, k) => hatch(t, 4000 + k));
  const westbound = Array.from({ length: 3 }, (_, k) => hatch(t, 4100 + k));
  keepOnly(t, ...eastbound, ...westbound);
  eastbound.forEach((c, k) => place(c, mainRoad, at - 40 - 25 * k, 12));
  westbound.forEach((c, k) => {
    place(c, mainRoad, at + 40 + 25 * k, 12);
    c.dir = -1;
  });
  for (const c of t.cars) c.offset = laneOffset(mainRoad, 1, VEHICLES.hatchback.width);
  let slowest = Infinity;
  for (let i = 0; i < 160; i++) {
    t.step(0.05);
    for (const c of t.cars) slowest = Math.min(slowest, c.v);
  }
  assert.ok(slowest > 9, `a car slowed to ${slowest.toFixed(1)} m/s for the other stream`);
});

test("brakeOn has hysteresis: hard braking lights it, a light touch keeps it, easing off lets it go", () => {
  assert.equal(brakeOn(false, -BRAKE_ON_MS2 - 0.1, 10), true);
  assert.equal(brakeOn(false, -(BRAKE_ON_MS2 + BRAKE_OFF_MS2) / 2, 10), false); // between the two: stays off
  assert.equal(brakeOn(true, -(BRAKE_ON_MS2 + BRAKE_OFF_MS2) / 2, 10), true); // ...and stays on
  assert.equal(brakeOn(true, -BRAKE_OFF_MS2 + 0.05, 10), false);
  assert.equal(brakeOn(true, 1, 10), false); // speeding up
  assert.equal(brakeOn(false, 0, 10), false); // cruising
  // Acceleration wobbling around the thresholds does not flicker the light.
  let on = false;
  let flips = 0;
  for (const acc of [-1.0, -0.5, -0.8, -0.4, -0.7, -0.3, -0.6, -0.5, -0.9]) {
    const next = brakeOn(on, acc, 10);
    if (next !== on) flips++;
    on = next;
  }
  assert.equal(flips, 1);
});

test("a stopped vehicle holds its brake lights until it pulls away", () => {
  assert.equal(brakeOn(false, 0, 0), true); // held at a queue or junction
  assert.equal(brakeOn(true, 0, 0), true);
  assert.equal(brakeOn(true, 1.2, 0.1), false); // pulling away
});

test("easeBrake rises almost at once, fades more slowly, and stays within 0..1", () => {
  assert.ok(easeBrake(0, true, 0.05) >= 0.5);
  assert.equal(easeBrake(0.9, true, 0.5), 1);
  const faded = easeBrake(1, false, 0.05);
  assert.ok(faded < 1 && faded > 0.5, "fades over several frames");
  assert.equal(easeBrake(0.1, false, 1), 0);
  assert.equal(easeBrake(0.3, false, 0), 0.3);
});

test("lamps are off in daylight, on at night, tail lights dimmer than headlights, and rise smoothly with the night", () => {
  assert.deepEqual(lampLevels(0), { head: 0, tail: 0 });
  assert.equal(lampLevels(1).head, 1);
  const last = { head: 0, tail: 0 };
  let prev = lampLevels(0, last).head;
  for (let n = 0.01; n <= 1.0001; n += 0.01) {
    const { head, tail } = lampLevels(n, last);
    assert.ok(head >= prev - 1e-12, "never dims as it gets darker");
    assert.ok(tail <= head);
    assert.ok(head - prev < 0.1, "no jump");
    prev = head;
  }
  const out = { head: -1, tail: -1 };
  assert.equal(lampLevels(0.5, out), out); // fills the object it is given
  assert.ok(out.head > 0.9, "on well before it is fully dark");
});

test("a vehicle lights its brakes as it slows for a stopped one, and not while cruising", () => {
  const net = buildNetwork([road(-0.1, -0.09, { oneway: 1, cls: "tertiary" })]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const [lead, back] = t.cars;
  keepOnly(t, lead, back);
  lead.s = 400;
  lead.v = 0;
  lead.speedFactor = 0.01; // sits still
  back.s = 100;
  back.v = 12;
  back.speedFactor = 1;
  let cruised = true;
  let sawBrake = false;
  let stopped = false;
  for (let i = 0; i < 1200; i++) {
    lead.v = 0;
    t.step(0.05);
    if (i < 5 && back.braking) cruised = false; // far from the queue: no brake
    if (back.braking && back.v > 1) sawBrake = true;
    if (back.v < 0.3) {
      stopped = true;
      break;
    }
  }
  assert.ok(cruised, "no brake lights while cruising");
  assert.ok(sawBrake, "brake lights came on while slowing");
  assert.ok(stopped);
  for (let i = 0; i < 10; i++) t.step(0.05);
  assert.equal(back.braking, true, "and stay on while it waits");
  assert.ok(back.brake > 0.99);
  // The queue clears: the follower pulls away and lets go of the brake.
  lead.speedFactor = 1.1;
  for (let i = 0; i < 400 && back.braking; i++) t.step(0.05);
  assert.equal(back.braking, false);
});
