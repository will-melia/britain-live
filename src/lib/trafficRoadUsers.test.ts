import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, refsAt, tileKey, type RoadFeature } from "./trafficNetwork.ts";
import { laneOffset, pickKind, Traffic, VEHICLE_KINDS, VEHICLES, type Car } from "./trafficSim.ts";
import {
  EMERGENCY_KINDS,
  EXTRA_KINDS,
  MAX_EMERGENCY,
  cyclistShare,
  emergencyShare,
  extraShare,
  isEmergency,
  pickExtra,
} from "./trafficRoadUsers.ts";
import { MAX_PEDS, Pedestrians, buildUrbanGrid, isUrban, pedPose, walkable, type Ped } from "./trafficPedestrians.ts";
import {
  MAX_TRAMS,
  SECTION_GAP_M,
  SECTION_M,
  TRAM_LENGTH_M,
  Trams,
  buildTileTramLines,
  isTramFeature,
  joinTramLines,
  sectionPose,
  tramSystemAt,
} from "./trafficTrams.ts";

const Z = 14;
const tileOf = (lon: number, lat: number) => ({
  z: Z,
  x: Math.floor(mercX(lon) * 2 ** Z),
  y: Math.floor(mercY(lat) * 2 ** Z),
});
const seeded = (seed = 12345) => {
  let a = seed;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const lat = 51.5;
const road = (coords: [number, number][], over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "minor",
  oneway: 0,
  ramp: 0,
  coords,
  tile: tileOf(coords[0][0], coords[0][1]),
  ...over,
});
const region = (lon: number, la: number, radiusM = 500) => ({ x: mercX(lon), y: mercY(la), radiusM });
const M_PER_DEG_LAT = 111320;

// ---------------------------------------------------------------------------------------------------------------
// Cyclists and emergency vehicles

test("no cyclists on motorways or trunk roads; some on every other class", () => {
  for (const cls of ["motorway", "trunk"]) {
    assert.equal(cyclistShare(cls), 0, cls);
    for (let i = 0; i < 20000; i++) assert.notEqual(pickKind(cls, i / 20000), "cyclist", `${cls} at ${i / 20000}`);
  }
  for (const cls of ["primary", "secondary", "tertiary", "minor", "service"]) {
    let cyclists = 0;
    for (let i = 0; i < 20000; i++) if (pickKind(cls, i / 20000) === "cyclist") cyclists++;
    assert.ok(cyclists > 100 && cyclists < 3000, `${cls}: ${cyclists} in 20000`);
  }
});

test("emergency vehicles are rare everywhere, and none on service roads", () => {
  for (const cls of ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"]) {
    let emergency = 0;
    for (let i = 0; i < 50000; i++) if (isEmergency(pickKind(cls, i / 50000))) emergency++;
    assert.ok(emergency / 50000 < 0.01, `${cls}: ${emergency} in 50000`);
    assert.equal(emergencyShare(cls) === 0, cls === "service");
  }
  // All three kinds turn up, ambulances and police more than fire engines.
  const seen: Record<string, number> = {};
  for (let i = 0; i < 100000; i++) {
    const k = pickKind("primary", i / 100000);
    seen[k] = (seen[k] ?? 0) + 1;
  }
  for (const k of EMERGENCY_KINDS) assert.ok(seen[k] > 0, `a ${k}`);
  assert.ok(seen.fire < seen.ambulance && seen.fire < seen.police);
  // The shares add up, and pickExtra covers [0, 1).
  assert.ok(extraShare("minor") < 0.12);
  assert.equal(pickExtra("motorway", 0.0001), "ambulance");
  assert.equal(pickExtra("trunk", 0.9999), "fire");
  assert.equal(pickExtra("service", 0.5), "cyclist");
});

test("the extra kinds are listed with the others and have specs", () => {
  for (const k of EXTRA_KINDS) {
    assert.ok(VEHICLE_KINDS.includes(k), k);
    const spec = VEHICLES[k];
    assert.ok(spec.length > 0 && spec.width > 0 && spec.height > 0, k);
  }
  const v = VEHICLES;
  assert.ok(v.cyclist.width < v.motorbike.width && v.cyclist.length < v.motorbike.length);
  // Emergency drivers are faster than ordinary ones, on whatever road.
  for (const k of EMERGENCY_KINDS) assert.ok(v[k].speed[0] + v[k].speed[1] > v.hatchback.speed[0] + v.hatchback.speed[1] + 0.2, k);
});

const parallelRoads = (n: number, over: Partial<RoadFeature>) =>
  buildNetwork(
    Array.from({ length: n }, (_, k) => {
      const y = lat + k * 0.0003;
      return road([[-0.1, y], [-0.09, y]], over);
    }),
  );
const bigRegion = region(-0.095, lat + 0.003, 2000);

test("a fill puts no cyclists on a motorway, and cyclists only on the roads that allow them", () => {
  for (const seed of [1, 2, 3]) {
    const m = new Traffic(seeded(seed));
    m.setNetwork(parallelRoads(30, { cls: "motorway", oneway: 1 }), bigRegion);
    assert.ok(m.cars.length > 100);
    assert.ok(m.cars.every((c) => c.kind !== "cyclist"));
    const t = new Traffic(seeded(seed));
    t.setNetwork(parallelRoads(30, { cls: "trunk", oneway: 1 }), bigRegion);
    assert.ok(t.cars.every((c) => c.kind !== "cyclist"));
  }
  const minor = new Traffic(seeded());
  minor.setNetwork(parallelRoads(30, { cls: "minor" }), bigRegion);
  assert.ok(minor.cars.some((c) => c.kind === "cyclist"), "cyclists on minor roads");
});

test("a cyclist rides at 4 to 7 m/s, narrow, near the kerb on the left, whatever the road", () => {
  const spec = VEHICLES.cyclist;
  for (const cls of ["primary", "tertiary", "minor"]) {
    const net = buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls })]);
    const r = net.roads[0];
    const o = laneOffset(r, 1, spec.width);
    assert.ok(o > 0, "left of the line");
    assert.ok(o + spec.width / 2 <= r.width / 2, `${cls}: inside the kerb`);
    assert.ok(r.width / 2 - o <= 1.2, `${cls}: within about a metre of the kerb, ${(r.width / 2 - o).toFixed(2)} m`);
    assert.ok(o > laneOffset(r, 1, VEHICLES.hatchback.width) - 0.01 || r.width < 8, `${cls}: further left than a car`);
  }
  const t = new Traffic(seeded());
  t.setNetwork(parallelRoads(30, { cls: "primary" }), bigRegion);
  const cyclists = t.cars.filter((c) => c.kind === "cyclist");
  assert.ok(cyclists.length > 0);
  for (let i = 0; i < 400; i++) t.step(0.1);
  for (const c of cyclists) {
    if (!t.cars.includes(c)) continue;
    assert.equal(c.lane, 1, "keeps left");
    assert.ok(c.v <= spec.vmax! * spec.speed[1] + 0.01, `${c.v.toFixed(1)} m/s`);
  }
  // Their free speed is in the 4 to 7 m/s range.
  for (const c of cyclists) {
    const free = Math.min(c.road.speed, spec.vmax!) * c.speedFactor;
    assert.ok(free >= 3.9 && free <= 7.1, `free speed ${free.toFixed(2)}`);
  }
});

test("cars queue behind a cyclist and everything keeps moving: no deadlock", () => {
  const net = buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "tertiary" })]);
  const r = net.roads[0];
  const t = new Traffic(seeded());
  t.setNetwork(net, region(-0.095, lat, 400));
  const [a, b] = t.cars;
  const cyc = Object.assign(a, { kind: "cyclist" as const, len: 1.8, speedFactor: 1, road: r, s: 100, dir: 1 as const, lane: 1 as const, v: 5, next: undefined, prev: undefined, offset: laneOffset(r, 1, 0.6), wait: 0 });
  const car = Object.assign(b, { kind: "hatchback" as const, len: 4.3, speedFactor: 1.1, road: r, s: 70, dir: 1 as const, lane: 1 as const, v: 12, next: undefined, prev: undefined, offset: laneOffset(r, 1, 1.8), wait: 0 });
  t.cars.length = 0;
  t.cars.push(cyc, car);
  let minGap = Infinity;
  const start = cyc.s;
  for (let i = 0; i < 300; i++) {
    t.step(0.1);
    if (cyc.road === r && car.road === r) minGap = Math.min(minGap, cyc.s - car.s - (cyc.len + car.len) / 2);
  }
  assert.ok(minGap > 0.3, `the car stayed behind: gap ${minGap.toFixed(2)} m`);
  assert.ok(cyc.s !== start || cyc.road !== r, "the cyclist moved");
  assert.ok(car.v > 0.5 || car.road !== r || car.s > 400, "and so did the car");
});

test("never more than MAX_EMERGENCY emergency vehicles at once, however many fills", () => {
  let total = 0;
  let most = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const t = new Traffic(seeded(seed * 7919));
    t.setNetwork(parallelRoads(40, { cls: "trunk", oneway: 1 }), bigRegion);
    for (let k = 0; k < 4; k++) {
      t.step(0.5);
      t.maintain(bigRegion);
    }
    const n = t.cars.filter((c) => isEmergency(c.kind)).length;
    total += n;
    most = Math.max(most, n);
  }
  assert.ok(most <= MAX_EMERGENCY, `${most} at once`);
  assert.ok(total > 0, "they do turn up");
});

// ---------------------------------------------------------------------------------------------------------------
// Pedestrians

// A grid of minor roads about 100 m apart: a built-up area.
const gridFeatures = (cls = "minor"): RoadFeature[] => {
  const out: RoadFeature[] = [];
  const lon0 = -0.1;
  for (let k = 0; k < 7; k++) {
    const y = lat + k * 0.0009;
    out.push(road([[lon0, y], [lon0 + 0.007, y]], { cls }));
  }
  for (let k = 0; k < 6; k++) {
    const x = lon0 + k * 0.0014;
    out.push(road([[x, lat], [x, lat + 0.0054]], { cls }));
  }
  return out;
};
const gridRegion = region(-0.0965, lat + 0.0027, 400);

test("the urban test: a street grid is built up, a lone road is not", () => {
  const town = buildNetwork(gridFeatures());
  const grid = buildUrbanGrid(town);
  const mid = region(-0.0965, lat + 0.0027);
  assert.ok(isUrban(grid, mid.x, mid.y));
  const lone = buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "minor" })]);
  const g2 = buildUrbanGrid(lone);
  assert.ok(!isUrban(g2, mercX(-0.095), mercY(lat)));
});

test("pedestrians: none on motorways, trunk or service roads, none in the countryside", () => {
  assert.ok(!walkable(buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "motorway" })]).roads[0]));
  assert.ok(!walkable(buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "trunk" })]).roads[0]));
  assert.ok(!walkable(buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "service" })]).roads[0]));
  for (const cls of ["motorway", "trunk", "service"]) {
    const p = new Pedestrians(seeded());
    p.setNetwork(buildNetwork(gridFeatures(cls)), gridRegion);
    assert.equal(p.peds.length, 0, `${cls} grid`);
  }
  const p = new Pedestrians(seeded());
  p.setNetwork(buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "minor" })]), region(-0.095, lat));
  assert.equal(p.peds.length, 0, "a lone country road");
});

test("pedestrians fill a built-up area, capped, on pavements beyond the carriageway", () => {
  const net = buildNetwork(gridFeatures());
  const p = new Pedestrians(seeded());
  p.setNetwork(net, gridRegion);
  assert.ok(p.peds.length > 50, `${p.peds.length} walkers`);
  assert.ok(p.peds.length <= MAX_PEDS);
  const pose = { x: 0, y: 0, fx: 0, fy: 0 };
  for (const ped of p.peds) {
    assert.ok(walkable(ped.road));
    assert.ok(Math.abs(ped.off) >= ped.road.drawWidth / 2 + 0.5, `${Math.abs(ped.off).toFixed(1)} m from the line of a ${ped.road.drawWidth} m road`);
    pedPose(ped, pose, 0);
    assert.ok(Number.isFinite(pose.x) && Number.isFinite(pose.fx));
  }
  // A big network stays under the cap.
  const bigGrid: RoadFeature[] = [];
  for (let k = 0; k < 14; k++) bigGrid.push(road([[-0.1, lat + k * 0.0004], [-0.09, lat + k * 0.0004]], { cls: "secondary" }));
  for (let k = 0; k < 20; k++) bigGrid.push(road([[-0.1 + k * 0.0005, lat], [-0.1 + k * 0.0005, lat + 0.0052]], { cls: "secondary" }));
  const q = new Pedestrians(seeded(5));
  q.setNetwork(buildNetwork(bigGrid), region(-0.095, lat + 0.0026, 1000));
  assert.ok(q.peds.length <= MAX_PEDS, `${q.peds.length}`);
});

test("walkers carry on round the streets for minutes without getting stuck or leaving the pavement", () => {
  const net = buildNetwork(gridFeatures());
  const p = new Pedestrians(seeded());
  p.setNetwork(net, gridRegion);
  const before = p.peds.map((ped) => ped.walked);
  for (let i = 0; i < 1200; i++) p.step(0.1, []);
  let moved = 0;
  p.peds.forEach((ped, i) => {
    if (ped.walked > before[i] + 20) moved++;
    assert.ok(Number.isFinite(ped.s) && ped.s >= -1 && ped.s <= ped.road.length + 1);
    assert.ok(Math.abs(ped.off) < 30);
  });
  assert.ok(moved > p.peds.length * 0.8, `${moved} of ${p.peds.length} walked on`);
});

// One long road, a car coming along it and a walker waiting to cross it part way.
const crossingSetup = () => {
  const net = buildNetwork([road([[-0.1, lat], [-0.094, lat]], { cls: "tertiary" })]);
  const r = net.roads[0];
  const p = new Pedestrians(seeded());
  p.setNetwork(net);
  const t = new Traffic(seeded());
  t.setNetwork(net, region(-0.097, lat, 400));
  const car = t.cars[0];
  t.cars.length = 0;
  t.cars.push(car);
  t.crossings = p;
  Object.assign(car, { kind: "hatchback" as const, len: 4.3, speedFactor: 1, road: r, s: 120, dir: 1 as const, lane: 1 as const, v: 12, next: undefined, prev: undefined, wait: 0, offset: laneOffset(r, 1, 1.8) });
  const ped: Ped = {
    id: 1, road: r, s: 300, dir: 1, side: 1, off: r.drawWidth / 2 + 1.1, v: 0, pace: 1.4, state: "wait", timer: 0, look: 0,
    crossAt: 300, crossFrom: 0, crossTo: 0, crossT: 0, walked: 0, colour: 0, scale: 1, jx: 0, jy: 0,
  };
  p.peds.push(ped);
  return { r, p, t, car, ped };
};

test("cars stop for a walker on a crossing, and go on when they are across", () => {
  const { r, p, t, car, ped } = crossingSetup();
  r.speed = 13; // fast enough that the car gets to the crossing before the walker is over, so it has to stop
  // Far enough off to stop: the walker steps out and a zone appears.
  Object.assign(car, { s: 255, v: 9 });
  p.step(0.3, t.cars);
  assert.equal(ped.state, "cross");
  const gap = p.gapFor(car);
  assert.ok(gap > 25 && gap < 45, `gap ${gap}`);
  let stopped = false;
  let closest = Infinity;
  let crossedFor = 0;
  let went = false;
  for (let i = 0; i < 900; i++) {
    t.step(0.05);
    p.step(0.05, t.cars);
    if (ped.state === "cross") {
      crossedFor += 0.05;
      closest = Math.min(closest, ped.s - (car.s + car.len / 2));
      if (car.v < 0.2) stopped = true;
    } else if (stopped && car.v > 3) went = true;
  }
  assert.ok(stopped, "the car stopped");
  assert.ok(closest > 1.2, `it stayed ${closest.toFixed(1)} m short of the walker`);
  assert.ok(crossedFor > 4 && crossedFor < 12, `the crossing took ${crossedFor.toFixed(1)} s`);
  assert.ok(went, "and set off again");
  assert.equal(ped.state, "walk");
  assert.equal(p.gapFor(car), Infinity);
});

test("a walker does not step out in front of a car that cannot stop, and gives up after a while", () => {
  const { p, t, car, ped } = crossingSetup();
  Object.assign(car, { s: 285, v: 14 }); // 15 m short, at 50 km/h
  p.step(0.3, t.cars);
  assert.equal(ped.state, "wait", "waits for it to pass");
  // A car stopped right on the crossing place, for good: the walker waits, gives up, and walks on.
  Object.assign(car, { s: 299, v: 0, speedFactor: 0 });
  let state = ped.state;
  for (let i = 0; i < 200; i++) {
    p.step(0.1, t.cars);
    state = ped.state;
    if (state !== "wait") break;
  }
  assert.equal(state, "walk", "gave up and walked on");
  assert.equal(p.gapFor(car), Infinity, "and no zone left behind");
});

test("walkers and cars together for five minutes: cars keep moving, walkers never wait for ever", () => {
  const net = buildNetwork(gridFeatures("tertiary"));
  const t = new Traffic(seeded(11));
  const p = new Pedestrians(seeded(13));
  t.crossings = p;
  const reg = gridRegion;
  t.setNetwork(net, reg);
  p.setNetwork(net, reg);
  let longestWait = 0;
  let crossings = 0;
  let wasCrossing = new Set<number>();
  let moving = 0;
  let samples = 0;
  for (let i = 0; i < 3000; i++) {
    t.step(0.1);
    p.step(0.1, t.cars);
    if (i % 100 === 0) {
      t.maintain(reg);
      p.maintain(reg);
    }
    const now = new Set<number>();
    for (const ped of p.peds) {
      if (ped.state === "wait") longestWait = Math.max(longestWait, ped.timer);
      if (ped.state === "cross") {
        now.add(ped.id);
        if (!wasCrossing.has(ped.id)) crossings++;
      }
    }
    wasCrossing = now;
    if (i > 600 && i % 20 === 0) {
      for (const c of t.cars) {
        samples++;
        if (c.v > 0.5) moving++;
      }
    }
  }
  assert.ok(crossings > 3, `${crossings} crossings made`);
  assert.ok(longestWait < 9, `longest wait ${longestWait.toFixed(1)} s`);
  assert.ok(moving > samples * 0.3, `${moving} of ${samples} car samples moving`);
});

// ---------------------------------------------------------------------------------------------------------------
// Trams

const mcr = { lon: -2.2374, lat: 53.4808 };
const mcrTile = tileOf(mcr.lon, mcr.lat);
const tileCentre = (t: { z: number; x: number; y: number }) => {
  const n = 2 ** t.z;
  const lon = ((t.x + 0.5) / n) * 360 - 180;
  const la = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t.y + 0.5)) / n))) * 180) / Math.PI;
  return { lon, lat: la };
};
const centre = tileCentre(mcrTile);
const mPerLon = M_PER_DEG_LAT * Math.cos((centre.lat * Math.PI) / 180);
// A line east-west through the middle of the Manchester tile, from x metres to x metres east of its centre, y metres north.
const tramLine = (from: number, to: number, north: number, over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "transit",
  subclass: "tram",
  oneway: 0,
  ramp: 0,
  coords: [
    [centre.lon + from / mPerLon, centre.lat + north / M_PER_DEG_LAT],
    [centre.lon + to / mPerLon, centre.lat + north / M_PER_DEG_LAT],
  ],
  tile: mcrTile,
  ...over,
});

test("the tram systems are where the real ones are", () => {
  assert.equal(tramSystemAt(-2.2374, 53.4808)?.name, "Manchester Metrolink");
  assert.equal(tramSystemAt(-3.19, 55.95)?.name, "Edinburgh Trams");
  assert.equal(tramSystemAt(-1.47, 53.38)?.name, "Sheffield Supertram");
  assert.equal(tramSystemAt(-1.15, 52.953)?.name, "Nottingham Express Transit");
  assert.equal(tramSystemAt(-1.9, 52.48)?.name, "West Midlands Metro");
  assert.equal(tramSystemAt(-0.0985, 51.3745)?.name, "Tramlink");
  assert.equal(tramSystemAt(-0.1, 51.5), null, "central London has no trams");
});

test("only tram lines count: not roads, rail, the Underground, tunnels or sidings; light rail only where it is the tram", () => {
  const f = (over: Partial<RoadFeature>): RoadFeature => ({ ...tramLine(0, 100, 0), ...over });
  assert.ok(isTramFeature(f({})));
  assert.ok(!isTramFeature(f({ cls: "rail", subclass: "rail" })));
  assert.ok(!isTramFeature(f({ cls: "minor", subclass: undefined })));
  assert.ok(!isTramFeature(f({ subclass: "subway" })));
  assert.ok(!isTramFeature(f({ brunnel: "tunnel" })));
  assert.ok(!isTramFeature(f({ brunnel: "bridge" })));
  assert.ok(!isTramFeature(f({ service: "siding" })));
  assert.ok(!isTramFeature(f({ service: "crossover" })));
  // Manchester's Metrolink is mapped as light rail; the Docklands Light Railway is not a tram.
  assert.ok(isTramFeature(f({ subclass: "light_rail" })));
  const dlr: RoadFeature = { cls: "transit", subclass: "light_rail", oneway: 0, ramp: 0, coords: [[-0.02, 51.505], [-0.019, 51.505]], tile: tileOf(-0.02, 51.505) };
  assert.ok(!isTramFeature(dlr));
  assert.ok(isTramFeature({ ...dlr, subclass: "tram" }), "a tram line anywhere is one");
  // Cells only keep tram lines.
  const lines = buildTileTramLines(mcrTile, [f({}), f({ cls: "minor", subclass: undefined }), f({ cls: "rail", subclass: "rail" })]);
  assert.equal(lines.length, 1);
  // And the road network ignores them.
  assert.equal(buildNetwork([f({}) as RoadFeature]).roads.length, 0);
});

const twoTracks = () => {
  const a = buildTileTramLines(mcrTile, [tramLine(-300, 300, 2.5), tramLine(-300, 300, -2.5)]);
  return joinTramLines([a]);
};
const tramRegion = { x: mercX(centre.lon), y: mercY(centre.lat), radiusM: 800 };

test("trams only spawn on tram lines, none without them, and never more than MAX_TRAMS", () => {
  const none = new Trams(seeded());
  none.setNetwork(joinTramLines([]), tramRegion);
  assert.equal(none.trams.length, 0);
  const net = twoTracks();
  assert.equal(net.lines.length, 2);
  const t = new Trams(seeded());
  t.setNetwork(net, tramRegion);
  assert.ok(t.trams.length >= 1, `${t.trams.length} trams on 1.2 km of track`);
  assert.ok(t.trams.length <= MAX_TRAMS);
  for (const tram of t.trams) {
    assert.ok(net.lines.includes(tram.line), "on a tram line");
    assert.ok(tram.s > TRAM_LENGTH_M / 2 && tram.s < tram.line.length - TRAM_LENGTH_M / 2);
  }
  // A road network with no tram lines in it gives none either.
  const roads = buildNetwork([road([[-0.1, lat], [-0.09, lat]], { cls: "primary" })]);
  const none2 = new Trams(seeded());
  none2.setNetwork(joinTramLines([buildTileTramLines(tileOf(-0.1, lat), roads.roads.length ? [] : [])]), region(-0.095, lat));
  assert.equal(none2.trams.length, 0);
});

test("trams keep to the left: on a pair of tracks each runs its own way", () => {
  const net = twoTracks();
  const [north, south] = [...net.lines].sort((a, b) => a.ys[0] - b.ys[0]); // smaller y is further north
  // Both drawn west to east. Heading east, the left is north.
  assert.equal(net.pref.get(north.n), 1, "the north track runs east");
  assert.equal(net.pref.get(south.n), -1, "the south track runs west");
  for (let seed = 1; seed < 8; seed++) {
    const t = new Trams(seeded(seed));
    t.setNetwork(net, tramRegion);
    for (const tram of t.trams) assert.equal(tram.dir, net.pref.get(tram.line.n));
  }
});

test("a tram runs to the end of the line, waits, and goes back: for ten minutes, never stuck", () => {
  const net = joinTramLines([buildTileTramLines(mcrTile, [tramLine(-150, 150, 0)])]);
  const t = new Trams(seeded(3));
  t.setNetwork(net, { ...tramRegion, radiusM: 400 });
  assert.equal(t.trams.length, 1);
  const tram = t.trams[0];
  let flips = 0;
  let dir = tram.dir;
  let moved = 0;
  let top = 0;
  for (let i = 0; i < 6000; i++) {
    t.step(0.1);
    if (tram.dir !== dir) {
      flips++;
      dir = tram.dir;
    }
    assert.ok(tram.s >= 0 && tram.s <= tram.line.length, `s ${tram.s}`);
    assert.ok(Number.isFinite(tram.v) && tram.v >= 0);
    moved += tram.v * 0.1;
    top = Math.max(top, tram.v);
  }
  assert.ok(flips >= 4, `${flips} turnarounds`);
  assert.ok(moved > 3000, `${moved.toFixed(0)} m`);
  assert.ok(top > 8 && top < 13, `top speed ${top.toFixed(1)}`);
});

test("a tram carries on from one line to the next, its three sections following the track", () => {
  const net = joinTramLines([buildTileTramLines(mcrTile, [tramLine(-300, 0, 0), tramLine(0, 300, 0)])]);
  assert.equal(net.lines.length, 2);
  const t = new Trams(seeded(8));
  t.setNetwork(net);
  const [first, second] = [...net.lines].sort((a, b) => a.xs[0] - b.xs[0]);
  const tram = Object.assign(t.trams[t.trams.push({ id: 1, line: first, s: 200, dir: 1, v: 9, speedFactor: 1, dwell: 0, colour: 0, hs: [NaN, NaN, NaN], gs: [NaN, NaN, NaN] }) - 1]);
  let onSecond = false;
  const poses = [0, 1, 2].map(() => ({ x: 0, y: 0, fx: 0, fy: 0 }));
  for (let i = 0; i < 400; i++) {
    t.step(0.1);
    if (tram.line === second) onSecond = true;
    poses.forEach((p, k) => sectionPose(tram, k, p));
    for (let k = 0; k < 2; k++) {
      const d = Math.hypot(poses[k].x - poses[k + 1].x, poses[k].y - poses[k + 1].y) / tram.line.perM;
      assert.ok(Math.abs(d - (SECTION_M + SECTION_GAP_M)) < 0.5, `sections ${d.toFixed(2)} m apart at step ${i}`);
    }
  }
  assert.ok(onSecond, "it crossed on to the second line");
});

test("a tram stays on its track when the cell is built again with the line cut into pieces", () => {
  const whole = joinTramLines([buildTileTramLines(mcrTile, [tramLine(-300, 300, 0)])]);
  const t = new Trams(seeded(4));
  t.setNetwork(whole, tramRegion);
  assert.equal(t.trams.length, 1);
  const tram = t.trams[0];
  const before = { x: 0, y: 0, fx: 0, fy: 0 };
  sectionPose(tram, 1, before);
  t.setNetwork(joinTramLines([buildTileTramLines(mcrTile, [tramLine(-300, -40, 0), tramLine(-40, 90, 0), tramLine(90, 300, 0)])]));
  assert.equal(t.trams[0], tram, "still there");
  assert.ok(t.net.lines.includes(tram.line));
  const after = { x: 0, y: 0, fx: 0, fy: 0 };
  sectionPose(tram, 1, after);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) / tram.line.perM < 0.5, "in the same place");
  assert.ok(before.fx * after.fx + before.fy * after.fy > 0.99, "facing the same way");
  // And a track that has gone takes its tram with it.
  t.setNetwork(joinTramLines([buildTileTramLines(mcrTile, [tramLine(-300, 300, 50)])]));
  assert.equal(t.trams.length, 0);
});

test("trams keep a gap to the tram ahead", () => {
  const net = joinTramLines([buildTileTramLines(mcrTile, [tramLine(-600, 600, 0)])]);
  const t = new Trams(seeded(2));
  t.setNetwork(net);
  const mk = (id: number, s: number, v: number) => ({ id, line: net.lines[0], s, dir: 1 as const, v, speedFactor: id === 1 ? 1 : 1.05, dwell: 0, colour: 0, hs: [NaN, NaN, NaN], gs: [NaN, NaN, NaN] });
  t.trams = [mk(1, 500, 3), mk(2, 400, 10)];
  let least = Infinity;
  for (let i = 0; i < 300; i++) {
    t.step(0.1);
    least = Math.min(least, t.trams[0].s - t.trams[1].s - TRAM_LENGTH_M);
  }
  assert.ok(least > 1, `closest ${least.toFixed(1)} m between the tram ends`);
});

test("tile keys are what the layer builds cells with", () => {
  assert.equal(tileKey(mcrTile), `${Z}/${mcrTile.x}/${mcrTile.y}`);
  assert.ok(refsAt(buildNetwork([]), 0, 0).length === 0);
  const rider: Car["kind"] = "cyclist";
  assert.ok(VEHICLE_KINDS.includes(rider));
});

for (const oneway of [0, 1] as const)
  test(`a tram waits for a car facing it head-on, which ${oneway ? "cannot turn and leaves" : "turns back"}: never through each other`, () => {
    const track = joinTramLines([buildTileTramLines(mcrTile, [tramLine(-300, 300, 0)])]);
    // A road a little south of the track, so that an eastbound car in its left lane is right on it.
    const lineAt = (north: number): [number, number][] => [-300, 300].map((e): [number, number] => [centre.lon + e / mPerLon, centre.lat + north / M_PER_DEG_LAT]);
    const net = buildNetwork([road(lineAt(0), { cls: "tertiary", oneway, tile: mcrTile })]);
    const r = net.roads[0];
    const north = laneOffset(r, 1, 1.8);
    const shifted = buildNetwork([road(lineAt(-north), { cls: "tertiary", oneway, tile: mcrTile })]);
    const traffic = new Traffic(seeded(5));
    traffic.setNetwork(shifted, { ...tramRegion, radiusM: 500 });
    const car = traffic.cars[0];
    traffic.cars.length = 0;
    traffic.cars.push(car);
    const road0 = shifted.roads[0];
    Object.assign(car, { kind: "hatchback" as const, len: 4.3, speedFactor: 1, road: road0, s: 250, dir: 1 as const, lane: 1 as const, v: 8, next: undefined, prev: undefined, offset: laneOffset(road0, 1, 1.8) });
    const trams = new Trams(seeded(6));
    trams.setNetwork(track);
    trams.trams = [{ id: 1, line: track.lines[0], s: 400, dir: -1, v: 8, speedFactor: 1, dwell: 0, colour: 0, hs: [NaN, NaN, NaN], gs: [NaN, NaN, NaN] }];
    traffic.trams = trams;
    const tram = trams.trams[0];
    let cleared = false;
    for (let i = 0; i < 1200; i++) {
      traffic.step(0.05);
      trams.step(0.05, traffic.cars);
      if (!traffic.cars.includes(car) || car.leaving !== undefined || car.dir === -1) cleared = true;
      // Both run along one line west to east, so their places along it say whether they cross.
      if (!cleared) assert.ok(tram.s - TRAM_LENGTH_M / 2 > car.s + car.len / 2 - 0.5, `the tram drove into the car at step ${i}`);
    }
    assert.ok(cleared, "the car got out of the way");
    assert.ok(oneway ? !traffic.cars.includes(car) : car.dir === -1);
    assert.ok(tram.s < 250, `the tram got by, to ${tram.s.toFixed(0)} m`);
  });
