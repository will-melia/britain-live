import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, buildTileRoads, clipToRect, joinTiles, mercX, mercY, refsAt, type RoadFeature } from "./trafficNetwork.ts";
import { carPose, Traffic, type Car, type Pose } from "./trafficSim.ts";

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
  Object.assign(car, { road, s, dir: 1 as const, lane: 1 as const, v, speedFactor: 1, len: 4.3, next: undefined, prev: undefined, wait: 0 });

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
  const waiter = t.cars[0];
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
