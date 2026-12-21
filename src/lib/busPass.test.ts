import assert from "node:assert/strict";
import { test } from "node:test";
import { newBus } from "./busService.ts";
import { buildTileRoads, joinTiles, mercX, mercY, type Road, type RoadFeature } from "./trafficNetwork.ts";
import { Traffic, VEHICLES, type Car } from "./trafficSim.ts";

const Z = 14;
const lat = 51.5;
const W = -0.13;
const tile = { z: Z, x: Math.floor(mercX(W) * 2 ** Z), y: Math.floor(mercY(lat) * 2 ** Z) };
const east = (over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "tertiary",
  oneway: 0,
  ramp: 0,
  coords: [[W, lat], [W + 600 / 69_300, lat]],
  tile,
  ...over,
});

function setup(feature: RoadFeature) {
  const roads = buildTileRoads(tile, [feature]);
  const t = new Traffic(() => 0.5);
  t.setNetwork(joinTiles([roads]));
  return { t, road: roads[0] };
}

let nextId = 1;
function add(t: Traffic, road: Road, over: Partial<Car>): Car {
  const kind = over.kind ?? "hatchback";
  const car: Car = {
    id: nextId++,
    road,
    s: 0,
    dir: 1,
    v: 0,
    speedFactor: 1,
    lane: 1,
    offset: road.oneway === 0 ? road.width / 4 : 0,
    kind,
    len: VEHICLES[kind].length,
    colour: 0,
    jx: 0,
    jy: 0,
    uturn: 0,
    wait: 0,
    key: 0,
    prog: 0,
    braking: false,
    brake: 0,
    ...over,
  };
  t.cars.push(car);
  return car;
}
// A bus standing at a stop, pulled to the kerb, for this long.
const standing = (t: Traffic, road: Road, s: number, dwell: number, over: Partial<Car> = {}) =>
  add(t, road, { kind: "bus", s, offset: road.oneway === 0 ? road.width / 2 - 1.5 : road.width / 2 - 1.5, bus: { ...newBus(), dwell, pull: road.oneway === 0 ? road.width / 4 - 1.5 : road.width / 2 - 1.5 }, ...over });

// Any two vehicles on the same piece of road at the same time?
function overlap(cars: Car[]): string | null {
  for (const a of cars)
    for (const b of cars) {
      if (a.id >= b.id || a.road !== b.road) continue;
      const along = Math.abs(a.s - b.s) - (a.len + b.len) / 2;
      const across = Math.abs(a.offset * a.dir - b.offset * b.dir) - (VEHICLES[a.kind].width + VEHICLES[b.kind].width) / 2;
      if (along < -0.1 && across < -0.05) return `${a.id} and ${b.id}: ${along.toFixed(1)} m along, ${across.toFixed(1)} m across`;
    }
  return null;
}

// Runs until done() or the time is up, checking for overlaps all the way. Returns the seconds it took.
function run(t: Traffic, seconds: number, done: () => boolean) {
  for (let i = 0; i < seconds * 20; i++) {
    t.step(0.05);
    assert.equal(overlap(t.cars), null, `at ${(i / 20).toFixed(1)} s`);
    if (done()) return i / 20;
  }
  return Infinity;
}

test("with the other lane clear, a car goes round a standing bus and back into its own lane", () => {
  const { t, road } = setup(east());
  const bus = standing(t, road, 200, 25);
  const car = add(t, road, { s: 150, v: 8 });
  let furthestOut = 9;
  const took = run(t, 20, () => {
    furthestOut = Math.min(furthestOut, car.offset);
    return car.s > bus.s + 20 && !car.around;
  });
  assert.ok(took < 20 && bus.bus!.dwell > 0, "past while the bus still stands");
  assert.ok(furthestOut < 0.75, `it swung out (${furthestOut.toFixed(1)} m)`);
  assert.ok(Math.abs(car.offset - road.width / 4) < 0.3, "back in lane");
});

test("with traffic coming it waits for a gap, and nothing overlaps or locks up", () => {
  const { t, road } = setup(east());
  const bus = standing(t, road, 250, 30);
  const car = add(t, road, { s: 220, v: 3 });
  const second = add(t, road, { s: 200, v: 3 });
  const oncoming = [280, 320, 370, 430, 500].map((s) => add(t, road, { s, dir: -1, v: 8 }));
  let wentAt = -1;
  let now = 0;
  const took = run(t, 90, () => {
    now += 0.05;
    if (car.around && wentAt < 0) {
      wentAt = now;
      assert.ok(oncoming.every((o) => !t.cars.includes(o) || o.dir === 1 || o.s > 265 + 30 || o.s < car.s), "nothing close when it pulled out");
    }
    return car.s > 320 && second.s > 320 && bus.s > 320;
  });
  assert.ok(wentAt < 0 || wentAt > 3, `waited for the oncoming cars (${wentAt.toFixed(1)} s)`);
  assert.ok(took < 90, "everyone got through");
});

test("on a narrow road with no room it waits behind", () => {
  const { t, road } = setup(east({ cls: "service" }));
  const bus = standing(t, road, 200, 15, { offset: 0.5 });
  const car = add(t, road, { s: 170, v: 4, offset: 1 });
  run(t, 14, () => false);
  assert.ok(car.s < bus.s && !car.around && car.v < 0.5);
});

test("on a wide one-way road it changes lane to pass", () => {
  const { t, road } = setup(east({ cls: "primary", oneway: 1 }));
  const bus = standing(t, road, 200, 25, { lane: 1, offset: 4.5, bus: { ...newBus(), dwell: 25, pull: 1.75 } });
  const car = add(t, road, { s: 160, v: 8, lane: 1, offset: 2.75 });
  const took = run(t, 20, () => car.s > bus.s + 20);
  assert.ok(took < 20);
  assert.equal(car.lane, -1);
});

test("buses standing on both sides of the road do not lock it", () => {
  const { t, road } = setup(east());
  const a = standing(t, road, 250, 20);
  const b = standing(t, road, 290, 20, { dir: -1 });
  const east1 = add(t, road, { s: 225, v: 3 });
  const west1 = add(t, road, { s: 315, dir: -1, v: 3 });
  const took = run(t, 70, () => east1.s > 330 && west1.s < 210 && a.s > 300 && b.s < 240);
  assert.ok(took < 70, "all four got by");
});
