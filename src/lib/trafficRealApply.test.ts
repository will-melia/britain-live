import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { LIVE_WINDOW_MS, RealTrafficOverlay } from "./trafficRealApply.ts";
import { focusWeight, Traffic } from "./trafficSim.ts";
import type { Incident, SiteProfile } from "./trafficRealParse.ts";

const Z = 14;
const tileOf = (lon: number, lat: number) => ({ z: Z, x: Math.floor(mercX(lon) * 2 ** Z), y: Math.floor(mercY(lat) * 2 ** Z) });
const line = (cls: string, oneway: number, coords: [number, number][]): RoadFeature => ({ cls, oneway, ramp: 0, coords, tile: tileOf(coords[0][0], coords[0][1]) });

// A motorway running east (one way), another running west beside it, a main road and a minor road across the view.
const east = line("motorway", 1, [[0.001, 51.5], [0.009, 51.5]]);
const west = line("motorway", -1, [[0.001, 51.5004], [0.009, 51.5004]]); // end to start only: travels west
const primary = line("primary", 0, [[0.001, 51.503], [0.009, 51.503]]);
const minor = line("minor", 0, [[0.001, 51.506], [0.009, 51.506]]);
const net = () => buildNetwork([east, west, primary, minor]);
const byCls = (n: ReturnType<typeof net>, cls: string, oneway?: number) => n.roads.find((r) => r.cls === cls && (oneway === undefined || r.oneway === oneway))!;
// What each road was built with (from the speed limit rules), to compare against after applying data.
const built = (cls: string, oneway?: number) => byCls(net(), cls, oneway);

const flat = (mph: number, flow: number): Pick<SiteProfile, "mph" | "flow"> => ({ mph: Array(48).fill(mph), flow: Array(48).fill(flow) });
const site = (over: Partial<SiteProfile> = {}): SiteProfile => ({ id: "1", lon: 0.005, lat: 51.5, bearing: 90, ...flat(20, 1200), ...over });
const incident = (over: Partial<Incident> = {}): Incident => ({
  id: "i",
  lon: 0.005,
  lat: 51.503,
  severity: 2,
  closed: false,
  kind: "works",
  corridors: [],
  text: "",
  ...over,
});
const MPH = 0.44704;
const monday = new Date("2026-12-21T09:00:00Z");

test("with no data, roads keep the speed and density they were built with", () => {
  const n = net();
  const before = n.roads.map((r) => [r.speed, r.density]);
  const o = new RealTrafficOverlay();
  o.apply(n, monday);
  assert.deepEqual(n.roads.map((r) => [r.speed, r.density]), before);
});

test("a measured slow speed pulls the motorway toward it, the way it runs, and nothing else", () => {
  const n = net();
  const m = byCls(n, "motorway", 1);
  const w = byCls(n, "motorway", -1);
  const base = m.speed;
  const o = new RealTrafficOverlay();
  o.setSites([site()]);
  const primaryBase = byCls(n, "primary").speed;
  const stats = o.apply(n, monday);
  assert.equal(stats.sites, 1);
  assert.ok(m.speed < base * 0.6, `eastbound speed ${m.speed} should be well under ${base}`);
  assert.ok(m.speed > 20 * MPH, "but not below the measured speed");
  assert.equal(w.speed, base, "the other carriageway is not the one measured");
  assert.equal(byCls(n, "primary").speed, primaryBase, "other classes are left alone");
  assert.ok(m.density > 14, "1200 vehicles an hour at 20 mph is a dense queue");
});

test("applying again does not compound, and dropping the data restores the roads", () => {
  const n = net();
  const m = byCls(n, "motorway", 1);
  const o = new RealTrafficOverlay();
  o.setSites([site()]);
  o.apply(n, monday);
  const once = m.speed;
  o.apply(n, monday);
  assert.equal(m.speed, once);
  o.setSites([]);
  o.apply(n, monday);
  assert.equal(m.speed, built("motorway", 1).speed);
  assert.equal(m.density, built("motorway", 1).density);
});

test("a site with nothing measured at this hour changes nothing", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setSites([site({ mph: Array(48).fill(null) })]);
  o.apply(n, monday);
  assert.equal(byCls(n, "motorway", 1).speed, built("motorway", 1).speed);
});

test("a closure shuts the road: crawl speed, no new cars; neighbours carry on", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ closed: true })], []);
  const stats = o.apply(n, monday);
  const p = byCls(n, "primary");
  assert.equal(p.density, 0);
  assert.ok(p.speed < built("primary").speed * 0.1);
  assert.equal(stats.closedRoads, 1);
  assert.equal(byCls(n, "minor").speed, built("minor").speed);
  assert.equal(byCls(n, "motorway", 1).speed, built("motorway", 1).speed);
});

test("roadworks slow the road by their severity", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ severity: 2 })], []);
  o.apply(n, monday);
  const p = byCls(n, "primary");
  assert.ok(Math.abs(p.speed - built("primary").speed * 0.55) < 1e-9);
  assert.ok(p.density > 0 && p.density < built("primary").density);
});

test("a disruption away from any road, or outside the view, does nothing", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ lat: 51.52 }), incident({ lon: 5, lat: 55 })], []);
  const stats = o.apply(n, monday);
  assert.equal(stats.incidentRoads, 0);
});

test("a drawn stretch affects only the roads inside it", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  // A thin box around the minor road only.
  const ring: [number, number][] = [[0, 51.5058], [0.01, 51.5058], [0.01, 51.5062], [0, 51.5062], [0, 51.5058]];
  o.setIncidents([incident({ lat: 51.506, severity: 3, rings: [ring] })], []);
  o.apply(n, monday);
  assert.ok(Math.abs(byCls(n, "minor").speed - built("minor").speed * 0.35) < 1e-9);
  assert.equal(byCls(n, "primary").speed, built("primary").speed);
});

test("a corridor rated serious slows the road beyond the disruption", () => {
  // Two main-road pieces: one under the disruption and one about 140 m on.
  const pieces = () => buildNetwork([line("primary", 0, [[0.001, 51.503], [0.0035, 51.503]]), line("primary", 0, [[0.0035, 51.503], [0.009, 51.503]])]);
  const [first, second] = pieces().roads.map((r) => r.speed);
  const withCorridor = pieces();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ lon: 0.0015, severity: 1, corridors: ["a20"] })], [{ id: "a20", name: "A20", severity: 3 }]);
  o.apply(withCorridor, monday);
  assert.ok(Math.abs(withCorridor.roads[0].speed - first * 0.35) < 1e-9);
  assert.ok(Math.abs(withCorridor.roads[1].speed - second * 0.35) < 1e-9);
  // The same disruption on a corridor that is running well slows only its own stretch (minimal: 85%).
  const plain = pieces();
  o.setIncidents([incident({ lon: 0.0015, severity: 1, corridors: ["a20"] })], []);
  o.apply(plain, monday);
  assert.ok(Math.abs(plain.roads[0].speed - first * 0.85) < 1e-9);
  assert.equal(plain.roads[1].speed, second);
});

test("due() asks for a refresh when the hour of the week turns", () => {
  const o = new RealTrafficOverlay();
  o.apply(net(), monday);
  assert.equal(o.due(new Date(monday.getTime() + 60_000)), false);
  assert.equal(o.due(new Date(monday.getTime() + 3_600_000)), true);
});

test("a measured road takes its time of day from the measured flow alone, not the demand profile as well", () => {
  const n = net();
  const m = byCls(n, "motorway", 1);
  const w = byCls(n, "motorway", -1);
  const o = new RealTrafficOverlay();
  o.setSites([site({ ...flat(60, 1500) })]);
  o.apply(n, monday);
  assert.equal(m.timed, true);
  assert.ok(Math.abs(m.density - 1500 / (60 * MPH * 3.6)) < 1e-9, "the measured vehicles per km, as they are");
  assert.ok(!w.timed, "the other carriageway was not measured");

  const region = { x: mercX(0.005), y: mercY(51.502), radiusM: 2000 };
  // How many cars each road gets for a given share of busy-hour demand.
  const cars = (demand: number) => {
    let a = 7;
    const t = new Traffic(() => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32));
    t.setNetwork(n);
    // A few rounds, as the map does: one round can leave a place or two unfilled.
    for (let k = 0; k < 10; k++) t.maintain(region, undefined, demand);
    return { all: t.cars.length, measured: t.cars.filter((c) => c.road === m).length };
  };
  const busy = cars(1);
  const quiet = cars(0.1);
  const weight = (r: (typeof n.roads)[number]) => r.density * (r.length / 1000) * (r.oneway === 0 ? 2 : 1);
  // Streets carry more round the middle of the view; motorways and trunk roads their density as it is.
  const unmeasured = n.roads.filter((r) => r !== m).reduce((sum, r) => sum + weight(r) * (r.cls === "motorway" ? 1 : focusWeight(r, region)), 0);
  assert.ok(Math.abs(busy.all - (weight(m) + unmeasured)) <= 2, `${busy.all} cars at the busy hour`);
  assert.ok(Math.abs(quiet.all - (weight(m) + unmeasured * 0.1)) <= 2, `${quiet.all} cars at a quiet hour`);
  assert.ok(Math.abs(quiet.measured - busy.measured) <= busy.measured * 0.2, "the measured road is as busy as measured either way");

  o.setSites([]);
  o.apply(n, monday);
  assert.ok(!m.timed, "without data it follows the profile again");
});

test("in a preview hours away, measured speeds follow the clock shown and live disruptions are left out", () => {
  const n = net();
  const m = byCls(n, "motorway", 1);
  const p = byCls(n, "primary");
  const mph = Array<number>(48).fill(60);
  mph[1] = 30; // 01:00 on a weekday
  const o = new RealTrafficOverlay();
  o.setSites([site({ mph })]);
  o.setIncidents([incident({ closed: true })], []);
  o.apply(n, monday, monday);
  const dayMotorway = m.speed;
  assert.equal(p.density, 0, "live: the closure applies");
  const night = new Date("2026-12-21T01:00:00Z");
  assert.equal(o.due(night, monday), true);
  o.apply(n, night, monday);
  assert.ok(m.speed < dayMotorway, "the night's measured speed");
  assert.equal(p.density, built("primary").density, "preview: no closure");
  const nearly = new Date(monday.getTime() + LIVE_WINDOW_MS - 60_000);
  o.apply(n, nearly, monday);
  assert.equal(p.density, 0, "close to real time it is live");
});
