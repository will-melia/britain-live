import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { RealTrafficOverlay } from "./trafficRealApply.ts";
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
  const stats = o.apply(n, monday);
  assert.equal(stats.sites, 1);
  assert.ok(m.speed < base * 0.6, `eastbound speed ${m.speed} should be well under ${base}`);
  assert.ok(m.speed > 20 * MPH, "but not below the measured speed");
  assert.equal(w.speed, base, "the other carriageway is not the one measured");
  assert.equal(byCls(n, "primary").speed, 19, "other classes are left alone");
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
  assert.equal(m.speed, 29);
  assert.equal(m.density, 14);
});

test("a site with nothing measured at this hour changes nothing", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setSites([site({ mph: Array(48).fill(null) })]);
  o.apply(n, monday);
  assert.equal(byCls(n, "motorway", 1).speed, 29);
});

test("a closure shuts the road: crawl speed, no new cars; neighbours carry on", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ closed: true })], []);
  const stats = o.apply(n, monday);
  const p = byCls(n, "primary");
  assert.equal(p.density, 0);
  assert.ok(p.speed < 19 * 0.1);
  assert.equal(stats.closedRoads, 1);
  assert.equal(byCls(n, "minor").speed, 11);
  assert.equal(byCls(n, "motorway", 1).speed, 29);
});

test("roadworks slow the road by their severity", () => {
  const n = net();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ severity: 2 })], []);
  o.apply(n, monday);
  const p = byCls(n, "primary");
  assert.ok(Math.abs(p.speed - 19 * 0.55) < 1e-9);
  assert.ok(p.density > 0 && p.density < 12);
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
  assert.ok(Math.abs(byCls(n, "minor").speed - 11 * 0.35) < 1e-9);
  assert.equal(byCls(n, "primary").speed, 19);
});

test("a corridor rated serious slows the road beyond the disruption", () => {
  // Two main-road pieces: one under the disruption and one about 140 m on.
  const pieces = () => buildNetwork([line("primary", 0, [[0.001, 51.503], [0.0035, 51.503]]), line("primary", 0, [[0.0035, 51.503], [0.009, 51.503]])]);
  const withCorridor = pieces();
  const o = new RealTrafficOverlay();
  o.setIncidents([incident({ lon: 0.0015, severity: 1, corridors: ["a20"] })], [{ id: "a20", name: "A20", severity: 3 }]);
  o.apply(withCorridor, monday);
  assert.ok(Math.abs(withCorridor.roads[0].speed - 19 * 0.35) < 1e-9);
  assert.ok(Math.abs(withCorridor.roads[1].speed - 19 * 0.35) < 1e-9);
  // The same disruption on a corridor that is running well slows only its own stretch (minimal: 85%).
  const plain = pieces();
  o.setIncidents([incident({ lon: 0.0015, severity: 1, corridors: ["a20"] })], []);
  o.apply(plain, monday);
  assert.ok(Math.abs(plain.roads[0].speed - 19 * 0.85) < 1e-9);
  assert.equal(plain.roads[1].speed, 19);
});

test("due() asks for a refresh when the hour of the week turns", () => {
  const o = new RealTrafficOverlay();
  o.apply(net(), monday);
  assert.equal(o.due(new Date(monday.getTime() + 60_000)), false);
  assert.equal(o.due(new Date(monday.getTime() + 3_600_000)), true);
});
