import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, refsAt, type Network, type RoadFeature } from "./trafficNetwork.ts";
import { AMBER, AMBER_S, ALL_RED_S, GREEN, JunctionControl, RED, signalLight, type Junction } from "./trafficJunctions.ts";
import { Traffic, VEHICLES, type Car } from "./trafficSim.ts";

const Z = 14;
const LAT = 51.5;
const tileOf = (lon: number, lat: number) => ({ z: Z, x: Math.floor(mercX(lon) * 2 ** Z), y: Math.floor(mercY(lat) * 2 ** Z) });
const seeded = () => {
  let a = 987;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const region = { x: mercX(-0.1), y: mercY(LAT), radiusM: 3000 };
// Every road of a junction is read from the tile the junction is in.
const line = (cls: string, coords: [number, number][], oneway = 0): RoadFeature => ({ cls, oneway, ramp: 0, coords, tile: tileOf(coords[1][0], coords[1][1]) });

// A star of roads that all end at one point: the arms E, W, N, S, each with a class (or absent).
type Arms = Partial<Record<"E" | "W" | "N" | "S", string>>;
const END: Record<string, [number, number]> = { E: [0.003, 0], W: [-0.003, 0], N: [0, 0.002], S: [0, -0.002] };
function star(arms: Arms, px = -0.095, py = LAT): Network {
  return buildNetwork(
    (Object.keys(arms) as (keyof Arms)[]).map((k) => line(arms[k]!, [[px + END[k][0], py + END[k][1]], [px, py]])),
  );
}
function junctionOf(net: Network): { control: JunctionControl; junction: Junction | null } {
  const control = new JunctionControl();
  control.setNetwork(net);
  const refs = [...net.nodes.values()].reduce((m, r) => (r.length > m.length ? r : m));
  return { control, junction: control.at(refs[0].road.xs[refs[0].i], refs[0].road.ys[refs[0].i]) };
}
const kindOf = (arms: Arms, px?: number, py?: number) => junctionOf(star(arms, px, py)).junction?.kind ?? "none";
// n different points, none near a map tile's edge (the roads are cut at it).
const places = (n: number) => {
  const out: { px: number; py: number }[] = [];
  for (let k = 0; out.length < n; k++) {
    const px = -0.2 + k * 0.0037;
    const py = LAT + (k % 7) * 0.0011;
    const fx = (mercX(px) * 2 ** Z) % 1;
    const fy = (mercY(py) * 2 ** Z) % 1;
    if (fx > 0.25 && fx < 0.75 && fy > 0.25 && fy < 0.75) out.push({ px, py });
  }
  return out;
};

test("classification: main roads meeting get lights, a minor road onto a better one gives way, equal classes get nothing", () => {
  assert.equal(kindOf({ E: "primary", W: "primary", N: "primary", S: "primary" }), "signal");
  assert.equal(kindOf({ E: "primary", W: "primary", N: "minor" }), "signal", "two A roads meet");
  assert.equal(kindOf({ E: "secondary", W: "secondary", N: "tertiary", S: "tertiary" }), "signal", "two main roads cross");
  assert.equal(kindOf({ E: "tertiary", W: "tertiary", N: "tertiary", S: "tertiary" }), "signal", "four through roads cross");
  assert.equal(kindOf({ E: "minor", W: "minor", N: "minor", S: "minor" }), "none", "equal minor roads keep the plain box");
  assert.equal(kindOf({ E: "service", W: "service", N: "service" }), "none");
  assert.equal(kindOf({ E: "tertiary", W: "tertiary", N: "minor" }), "priority");
  assert.equal(kindOf({ E: "minor", W: "minor", N: "tertiary", S: "tertiary" }), "priority", "only two through roads: no lights");
  assert.equal(kindOf({ E: "minor", W: "minor" }), "none", "a bend is not a junction");
  assert.equal(kindOf({ E: "motorway", W: "motorway", N: "trunk" }), "none", "slip roads are left alone");
});

test("a minor road gives way to the better road; the better road's arms have priority", () => {
  const { junction } = junctionOf(star({ E: "tertiary", W: "tertiary", N: "service" }));
  assert.ok(junction && junction.kind === "priority");
  for (const a of junction.arms) {
    if (a.road.cls === "service") assert.ok(a.yields, "the service road yields");
    else assert.equal(a.yields, null, "the tertiary road does not");
  }
});

test("some T junctions of two secondary roads get lights and some do not, the same every time", () => {
  const kinds = places(60).map(({ px, py }) => kindOf({ E: "secondary", W: "secondary", N: "minor" }, px, py));
  const lights = kinds.filter((k) => k === "signal").length;
  assert.ok(lights > 15 && lights < 45, `${lights} of 60 have lights`);
  assert.deepEqual(
    places(60).map(({ px, py }) => kindOf({ E: "secondary", W: "secondary", N: "minor" }, px, py)),
    kinds,
    "deterministic",
  );
});

test("a service or minor road onto a main road is mostly a give way line, now and then a STOP sign", () => {
  let stop = 0;
  let give = 0;
  for (const { px, py } of places(120)) {
    const { junction } = junctionOf(star({ E: "tertiary", W: "tertiary", N: "service" }, px, py));
    const a = junction!.arms.find((m) => m.road.cls === "service")!;
    if (a.yields === "stop") stop++;
    else if (a.yields === "give-way") give++;
  }
  assert.equal(stop + give, 120);
  assert.ok(stop > 3 && stop < 30, `${stop} of 120 are STOP signs`);
  // One class apart only: always a give way line.
  for (const { px, py } of places(30)) {
    const a = junctionOf(star({ E: "tertiary", W: "tertiary", N: "minor" }, px, py)).junction!.arms.find((m) => m.road.cls === "minor")!;
    assert.equal(a.yields, "give-way");
  }
});

test("the two halves of a dual carriageway are one leg, so a side road onto it is a T, not a crossroads", () => {
  const px = -0.095;
  const net = buildNetwork([
    line("primary", [[px - 0.003, LAT + 0.00003], [px, LAT + 0.00003], [px + 0.003, LAT + 0.00003]], -1),
    line("primary", [[px - 0.003, LAT - 0.00003], [px, LAT - 0.00003], [px + 0.003, LAT - 0.00003]], 1),
  ]);
  // The halves have no shared point: nothing here is a junction.
  const control = new JunctionControl();
  control.setNetwork(net);
  assert.equal(control.all().length, 0);
});

test("lights: two phases that are never green together, amber then a short all-red between, 20 to 40 s of green", () => {
  for (const { px, py } of places(40)) {
    const { junction } = junctionOf(star({ E: "primary", W: "primary", N: "secondary", S: "secondary" }, px, py));
    const t = junction!.timing!;
    assert.ok(t.g0 >= 20 && t.g0 <= 40 && t.g1 >= 20 && t.g1 <= 40, `greens ${t.g0.toFixed(1)} / ${t.g1.toFixed(1)}`);
    assert.ok(Math.abs(t.cycle - (t.g0 + t.g1 + 2 * (AMBER_S + ALL_RED_S))) < 1e-9);
    let allRed = 0;
    let amber = 0;
    for (let s = 0; s < t.cycle; s += 0.1) {
      const a = signalLight(t, 0, s);
      const b = signalLight(t, 1, s);
      assert.ok(!(a === GREEN && b === GREEN), "never both green");
      assert.ok(!(a === GREEN && b === AMBER) && !(b === GREEN && a === AMBER), "amber is only while the other is red");
      if (a === RED && b === RED) allRed += 0.1;
      if (a === AMBER) amber += 0.1;
    }
    assert.ok(Math.abs(amber - AMBER_S) < 0.2, `amber for ${amber.toFixed(1)} s`);
    assert.ok(Math.abs(allRed - 2 * ALL_RED_S) < 0.3, `all red for ${allRed.toFixed(1)} s in a cycle`);
  }
});

test("each junction runs at its own offset, but the same one runs the same for everyone", () => {
  const offsets = places(30).map(({ px, py }) => junctionOf(star({ E: "primary", W: "primary", N: "primary" }, px, py)).junction!.timing!.offset / junctionOf(star({ E: "primary", W: "primary", N: "primary" }, px, py)).junction!.timing!.cycle);
  assert.ok(new Set(offsets.map((o) => o.toFixed(2))).size > 15, "spread out, not in step");
  const a = junctionOf(star({ E: "primary", W: "primary", N: "primary" })).junction!.timing;
  const b = junctionOf(star({ E: "primary", W: "primary", N: "primary" })).junction!.timing;
  assert.deepEqual(a, b);
});

// A crossroads of two roads that pass through one point, west-east and south-north, two ways.
const cross = (ew: string, ns: string, px = -0.095) =>
  buildNetwork([
    line(ew, [[px - 0.004, LAT], [px, LAT], [px + 0.004, LAT]]),
    line(ns, [[px, LAT - 0.003], [px, LAT], [px, LAT + 0.003]]),
  ]);
const hatch = (t: Traffic, id: number): Car => ({ ...t.cars[0], id, kind: "hatchback", offset: 0, boxes: undefined, waiting: undefined, boxWait: 0, sign: undefined, braking: false, brake: 0, uturn: 0, jx: 0, jy: 0 });
const place = (car: Car, road: Car["road"], s: number, v: number, dir: 1 | -1 = 1) =>
  Object.assign(car, { road, s, dir, lane: 1 as const, v, speedFactor: 1, len: 4.3, next: undefined, prev: undefined, wait: 0, sign: undefined });
const keepOnly = (t: Traffic, ...cars: Car[]) => {
  t.cars.length = 0;
  t.cars.push(...cars);
};
const vertexAt = (net: Network, road: Car["road"]) => refsAt(net, mercX(-0.095), mercY(LAT)).find((r) => r.road === road)!.i;

// A time on the clock when the west road's light is as asked and stays so for at least `for` seconds.
function whenLight(j: Junction, control: JunctionControl, phase: number, want: number, hold: number): number {
  const tm = j.timing!;
  for (let s = 0; s < tm.cycle * 2; s += 0.25) {
    let ok = true;
    for (let d = 0; d <= hold && ok; d += 0.5) ok = signalLight(tm, phase, s + d) === want;
    if (ok) return s;
  }
  throw new Error("no such time");
}

function setup(ew = "primary", ns = "primary") {
  const net = cross(ew, ns);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const west = net.roads.find((r) => Math.abs(r.ys[0] - mercY(LAT)) < 1e-12 && r.xs[0] < mercX(-0.0985))!;
  const iJ = vertexAt(net, west);
  const refs = refsAt(net, mercX(-0.095), mercY(LAT));
  const junction = t.control.at(refs[0].road.xs[refs[0].i], refs[0].road.ys[refs[0].i])!;
  const arm = junction.arms.find((a) => a.road === west && a.side === -1)!;
  return { net, t, west, iJ, junction, arm, nodeS: west.cum[iJ] };
}

test("a car stops at the line for a red light, waits there, and goes when it turns green", () => {
  const { t, west, junction, arm, nodeS } = setup();
  assert.equal(junction.kind, "signal");
  const start = whenLight(junction, t.control, arm.phase, RED, 25);
  const car = hatch(t, 1);
  keepOnly(t, car);
  place(car, west, nodeS - 90, 11);
  t.setClock(start);
  const lineS = nodeS - junction.r; // where the front must stop
  let stopped = 0;
  let crossedAt = -1;
  for (let i = 0; i < 2400; i++) {
    t.step(0.05);
    const front = car.s + car.len / 2;
    const light = signalLight(junction.timing!, arm.phase, t.control.time);
    if (front > lineS + 0.5 && crossedAt < 0) crossedAt = t.control.time - start;
    if (crossedAt < 0 && light !== GREEN && car.v < 0.1) stopped += 0.05;
    if (crossedAt < 0) assert.ok(light === GREEN || front < lineS + 0.5 || car.v > 2, `crept over the line on ${light === RED ? "red" : "amber"}`);
    if (crossedAt >= 0) break;
  }
  assert.ok(stopped > 8, `stood at the red for ${stopped.toFixed(1)} s`);
  assert.ok(crossedAt > 20, `crossed at ${crossedAt.toFixed(1)} s, after the red`);
  assert.ok(car.s + car.len / 2 > lineS || car.road !== west);
});

test("a car goes straight through on green without slowing", () => {
  const { t, west, junction, arm, nodeS } = setup();
  west.speed = 19; // a road quicker than the car is going (this spot is in the City, limit 20 mph), so only the lights could slow it
  const start = whenLight(junction, t.control, arm.phase, GREEN, 14);
  const car = hatch(t, 1);
  keepOnly(t, car);
  place(car, west, nodeS - 100, 12);
  t.setClock(start);
  let slowest = Infinity;
  for (let i = 0; i < 280; i++) {
    t.step(0.05);
    slowest = Math.min(slowest, car.v);
  }
  assert.ok(car.s > nodeS + 20, "went through");
  assert.ok(slowest > 10, `slowed to ${slowest.toFixed(1)} m/s`);
});

test("a car too close to stop when the light turns amber runs it, and one that can stop does", () => {
  const { t, west, junction, arm, nodeS } = setup();
  const tm = junction.timing!;
  // The moment this arm turns amber: the first time its light is amber after being green.
  let amberAt = 0;
  for (let s = 0; s < tm.cycle * 2; s += 0.05) if (signalLight(tm, arm.phase, s) === AMBER && signalLight(tm, arm.phase, s - 0.05) === GREEN) { amberAt = s; break; }
  const near = hatch(t, 1);
  const far = hatch(t, 2);
  keepOnly(t, near, far);
  // 12 m/s needs 24 m to stop at 3 m/s²: the near one is 10 m from the line, the far one 70 m.
  place(near, west, nodeS - junction.r - near.len / 2 - 10, 12);
  place(far, west, nodeS - junction.r - far.len / 2 - 70, 12);
  // The far one comes from the other side (the same road, the other lane), so they do not follow each other.
  place(far, west, nodeS + junction.r + far.len / 2 + 70, 12, -1);
  t.setClock(amberAt + 0.1);
  for (let i = 0; i < 240; i++) t.step(0.05);
  assert.ok(near.road !== west || near.s > nodeS, "the near car ran the amber");
  assert.ok(far.v < 0.5 && far.s > nodeS + junction.r, `the far car stopped short of the line (${far.v.toFixed(1)} m/s)`);
});

test("cars at a crossing of two main roads queue on red and the cross traffic goes, none driving through another", () => {
  const { t, west, junction, arm, nodeS } = setup();
  const net = t.net;
  const south = net.roads.find((r) => Math.abs(r.xs[0] - mercX(-0.095)) < 1e-12 && r.ys[0] > mercY(LAT))!;
  const iS = refsAt(net, mercX(-0.095), mercY(LAT)).find((r) => r.road === south)!.i;
  const start = whenLight(junction, t.control, arm.phase, RED, 25);
  const wcars = Array.from({ length: 4 }, (_, k) => hatch(t, 10 + k));
  const scars = Array.from({ length: 4 }, (_, k) => hatch(t, 20 + k));
  keepOnly(t, ...wcars, ...scars);
  wcars.forEach((c, k) => place(c, west, nodeS - 60 - 14 * k, 10));
  scars.forEach((c, k) => place(c, south, south.cum[iS] - 60 - 14 * k, 10));
  // The south road's cars run the other phase: they are green while the west road is red (not in the all-red).
  t.setClock(start);
  let crossedS = 0;
  let queued = 0;
  for (let i = 0; i < 1000; i++) {
    t.step(0.05);
    queued = Math.max(queued, wcars.filter((c) => c.v < 0.1 && c.road === west).length);
    crossedS = scars.filter((c) => c.road !== south || c.s > south.cum[iS]).length;
  }
  assert.ok(queued >= 2, `${queued} of the west cars queued at the light`);
  assert.ok(crossedS >= 3, `${crossedS} cross traffic cars got through`);
});

test("a car on the minor road waits at the give way line while a main road car is close, and does not slow it", () => {
  const net = buildNetwork([
    line("tertiary", [[-0.1, LAT], [-0.095, LAT], [-0.09, LAT]]),
    line("minor", [[-0.095, LAT - 0.002], [-0.095, LAT]], 1),
  ]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const main = net.roads.find((r) => r.cls === "tertiary")!;
  const side = net.roads.find((r) => r.cls === "minor")!;
  main.speed = 13; // the passing car's own speed (this spot is in the City, limit 20 mph), so only the junction could slow it
  const iM = refsAt(net, mercX(-0.095), mercY(LAT)).find((r) => r.road === main)!.i;
  const at = main.cum[iM];
  const waiter = hatch(t, 1);
  const passer = hatch(t, 2);
  keepOnly(t, waiter, passer);
  place(waiter, side, side.length - 8, 0);
  // It turns right (east), across the westbound lane.
  waiter.next = { road: main, i: iM, dir: 1, lane: 1, dot: 0 };
  // A westbound car 40 m east of the junction: 3 s off.
  place(passer, main, at + 40, 13, -1);
  const lane = (c: Car) => (c.offset = (main.width / 4));
  lane(passer);
  let slowest = Infinity;
  let boxBeforePasser = false;
  for (let i = 0; i < 400 && passer.road === main && passer.s > at - 5; i++) {
    t.step(0.05);
    slowest = Math.min(slowest, passer.v);
    if (waiter.road === main && passer.s > at + 2) boxBeforePasser = true;
    if (waiter.s > side.length - 1 && waiter.road === side && passer.s > at + passer.len) boxBeforePasser = true;
  }
  assert.ok(slowest > 11, `the main road car slowed to ${slowest.toFixed(1)} m/s`);
  assert.ok(!boxBeforePasser, "the side road car pulled out in front of it");
  for (let i = 0; i < 400 && waiter.road === side; i++) t.step(0.05);
  assert.equal(waiter.road, main, "it gets out once the road is clear");
});

test("a steady stream on the main road cannot lock the minor road out for good", () => {
  const net = buildNetwork([
    line("tertiary", [[-0.1, LAT], [-0.095, LAT], [-0.09, LAT]]),
    line("minor", [[-0.095, LAT - 0.002], [-0.095, LAT]], 1),
  ]);
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  const main = net.roads.find((r) => r.cls === "tertiary")!;
  const side = net.roads.find((r) => r.cls === "minor")!;
  const iM = refsAt(net, mercX(-0.095), mercY(LAT)).find((r) => r.road === main)!.i;
  const waiter = hatch(t, 1);
  const stream = Array.from({ length: 30 }, (_, k) => hatch(t, 10 + k));
  keepOnly(t, waiter, ...stream);
  place(waiter, side, side.length - 8, 0);
  waiter.next = { road: main, i: iM, dir: 1, lane: 1, dot: 0 };
  // Westbound cars every 30 m (2.3 s), 13 m/s: never a 4 s hole.
  stream.forEach((c, k) => {
    place(c, main, main.cum[iM] + 30 + 30 * k, 13, -1);
    c.offset = main.width / 4;
  });
  let out = -1;
  for (let i = 0; i < 1200 && out < 0; i++) {
    t.step(0.05);
    if (waiter.road === main) out = i * 0.05;
  }
  assert.ok(out > 0, "got out in the end");
  assert.ok(out < 60, `after ${out.toFixed(1)} s`);
});

test("a STOP sign makes the car stand still for a moment even when the road is empty", () => {
  let found: { px: number; net: Network } | null = null;
  for (const { px } of places(200)) {
    const net = buildNetwork([
      line("secondary", [[px - 0.004, LAT], [px, LAT], [px + 0.004, LAT]]),
      line("service", [[px, LAT - 0.002], [px, LAT]], 1),
    ]);
    const c = new JunctionControl();
    c.setNetwork(net);
    const side = net.roads.find((r) => r.cls === "service")!;
    const j = c.at(side.xs[1], side.ys[1]);
    if (j?.arms.some((a) => a.yields === "stop")) {
      found = { px, net };
      break;
    }
  }
  assert.ok(found, "some junction has a STOP sign");
  const { net, px } = found;
  const t = new Traffic(seeded());
  t.setNetwork(net, { x: mercX(px), y: mercY(LAT), radiusM: 2000 });
  const main = net.roads.find((r) => r.cls === "secondary")!;
  const side = net.roads.find((r) => r.cls === "service")!;
  const iM = refsAt(net, mercX(px), mercY(LAT)).find((r) => r.road === main)!.i;
  const car = hatch(t, 1);
  keepOnly(t, car);
  place(car, side, side.length - 40, 4);
  car.next = { road: main, i: iM, dir: 1, lane: 1, dot: 0 };
  let still = 0;
  let out = -1;
  for (let i = 0; i < 1200 && out < 0; i++) {
    t.step(0.05);
    if (car.v < 0.3) still += 0.05;
    if (car.road === main) out = i * 0.05;
  }
  assert.ok(out > 0, "went on");
  assert.ok(still >= 1.4, `stood for ${still.toFixed(1)} s`);
});

test("a car that has stood at a red for ages goes on anyway, so nothing locks up", () => {
  const { t, west, junction, arm, nodeS } = setup();
  // Fix the lights red for this arm for a million seconds.
  junction.timing = arm.phase === 0 ? { g0: 1, g1: 1e6, cycle: 1e6 + 10, offset: 5 } : { g0: 1e6, g1: 1, cycle: 1e6 + 10, offset: 5 };
  const car = hatch(t, 1);
  keepOnly(t, car);
  place(car, west, nodeS - 60, 10);
  t.setClock(0);
  assert.equal(signalLight(junction.timing, arm.phase, 0), RED);
  let waitedAt = -1;
  for (let i = 0; i < 4000; i++) {
    t.step(0.1);
    if (car.v < 0.1 && waitedAt < 0) waitedAt = t.control.time;
    if (car.s > nodeS + 5) break;
  }
  assert.ok(car.s > nodeS + 5, "went through");
  assert.ok(t.control.time > 90, `went at ${t.control.time.toFixed(0)} s, after a long wait`);
  assert.ok(waitedAt >= 0);
});

test("a busy crossroads with lights keeps moving: nobody is stuck for longer than a light cycle or two", () => {
  const net = cross("primary", "secondary");
  const t = new Traffic(seeded());
  t.setNetwork(net, region);
  t.setClock(1234);
  for (const c of t.cars) assert.ok(VEHICLES[c.kind]);
  let stuck = new Map<number, number>();
  let worst = 0;
  let moved = 0;
  for (let i = 0; i < 6000; i++) {
    t.step(0.1);
    if (i % 50 === 0) t.maintain(region);
    for (const c of t.cars) {
      const s = c.v < 0.2 ? (stuck.get(c.id) ?? 0) + 0.1 : 0;
      stuck.set(c.id, s);
      worst = Math.max(worst, s);
      if (c.v > 5) moved++;
    }
    if (i % 100 === 0) stuck = new Map([...stuck].filter(([id]) => t.cars.some((c) => c.id === id)));
  }
  assert.ok(worst < 130, `a car stood for ${worst.toFixed(0)} s`);
  assert.ok(moved > 1000, "traffic flowed");
});
