import assert from "node:assert/strict";
import { test } from "node:test";
import { buildProfiles, isClosure, parseCorridors, parseDisruptions, parseSites, pickSites, severityOf, slotAt, thin } from "./trafficRealParse.ts";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const point = (lon: number, lat: number) => ({ type: "Point", coordinates: [lon, lat] });

test("severity words map to levels, unknown words to none", () => {
  assert.deepEqual(["Minimal", "Moderate", "Serious", "Severe", "No impact", "Good", "?"].map(severityOf), [1, 2, 3, 4, 0, 0, 0]);
});

test("closure wording: whole-road closures count, lane closures do not", () => {
  assert.equal(isClosure(false, "[A124] Wood Lane (Both directions) at the junction of Morris Road - The road is closed due to a collision."), true);
  assert.equal(isClosure(false, "Road is closed due to Thames Water works."), true);
  assert.equal(isClosure(false, "One lane closed for resurfacing."), false);
  assert.equal(isClosure(true, "anything"), true);
});

test("keeps disruptions in force, with a place, and lifts collisions to at least moderate", () => {
  const rows = [
    { id: "a", status: "Active", severity: "Minimal", category: "Works", comments: "  Lights  in operation ", geography: point(-0.1, 51.5), corridorIds: ["a20"] },
    { id: "b", status: "Active", severity: "Minimal", category: "Collisions", comments: "The road is closed due to a collision.", geography: point(0.1, 51.5) },
    { id: "ended", status: "Active", severity: "Severe", category: "Works", endDateTime: "2026-12-19T00:00:00Z", geography: point(0, 51) },
    { id: "later", status: "Active", severity: "Severe", category: "Works", startDateTime: "2026-12-25T00:00:00Z", geography: point(0, 51) },
    { id: "done", status: "Recently Cleared", severity: "Severe", category: "Works", geography: point(0, 51) },
    { id: "nowhere", status: "Active", severity: "Severe", category: "Works" },
  ];
  const got = parseDisruptions(rows, NOW);
  assert.deepEqual(got.map((i) => i.id), ["a", "b"]);
  assert.equal(got[0].text, "Lights in operation");
  assert.deepEqual(got[0].corridors, ["a20"]);
  assert.equal(got[0].kind, "works");
  assert.equal(got[1].severity, 2);
  assert.equal(got[1].closed, true);
  assert.deepEqual(parseDisruptions({ not: "a list" }, NOW), []);
});

test("keeps the outer ring of a disruption polygon, thinned", () => {
  const ring = Array.from({ length: 200 }, (_, i) => [i / 1000, 51 + i / 1000]);
  ring.push(ring[0]);
  const [i] = parseDisruptions(
    [{ id: "p", status: "Active", severity: "Moderate", category: "Works", geography: point(0, 51), geometry: { type: "Polygon", coordinates: [ring] } }],
    NOW,
  );
  assert.equal(i.rings?.length, 1);
  assert.equal(i.rings![0].length, 48);
  assert.deepEqual(thin([[0, 0], [1, 1]], 5), [[0, 0], [1, 1]]);
});

test("corridors: only those worse than good are kept", () => {
  const got = parseCorridors([
    { id: "a1", displayName: "A1", statusSeverity: "Good" },
    { id: "a40", displayName: "A40", statusSeverity: "Serious" },
    { id: "a13", displayName: "A13", statusSeverity: "Minor" },
  ]);
  assert.deepEqual(got.map((c) => [c.id, c.severity]), [["a40", 3], ["a13", 1]]);
});

const rawSite = (id: string, name: string, lon: number, lat: number, dir: string, status = "Active") => ({
  Id: id,
  Name: name,
  Longitude: lon,
  Latitude: lat,
  Status: status,
  Description: `MIDAS site at ${name} priority 1 on link 1; GPS Ref: 1;2; ${dir}`,
});

test("sites: active only, with direction from the description", () => {
  const got = parseSites({ sites: [rawSite("1", "M4/1", -0.5, 51.5, "Westbound", "Inactive"), rawSite("2", "A1M/2", -0.3, 52.5, "Southbound"), rawSite("3", "M25/3", 0, 51.6, "Clockwise")] });
  assert.deepEqual(got.map((s) => [s.id, s.bearing]), [["2", 180], ["3", null]]);
});

test("picking spreads sites over a grid and skips repeated names", () => {
  const sites = parseSites({
    sites: [
      rawSite("1", "M1/a", -1.2, 52.2, "Northbound"),
      rawSite("2", "M1/b", -1.3, 52.3, "Northbound"), // same cell and direction as 1
      rawSite("3", "M1/c", -1.3, 52.3, "Southbound"), // same cell, other direction
      rawSite("4", "M1/d", -3.0, 54.0, "Northbound"),
      rawSite("5", "dup", -4.0, 55.0, "Northbound"),
      rawSite("6", "dup", -5.0, 56.0, "Northbound"),
    ],
  });
  assert.deepEqual(pickSites(sites, 0.5, 0.5, 10).map((s) => s.id), ["1", "3", "4"]);
  assert.equal(pickSites(sites, 0.5, 0.5, 2).length, 2);
});

test("profiles: volume-weighted speed and flow per hour, weekdays apart from weekends", () => {
  const sites = new Map(parseSites({ sites: [rawSite("7", "M5/x", -2, 52, "Northbound")] }).map((s) => [s.name, s]));
  const row = (date: string, interval: number, mph: string, vol: string) => ({
    "Site Name": "M5/x",
    "Report Date": `${date}T00:00:00`,
    "Time Interval": String(interval),
    "Avg mph": mph,
    "Total Volume": vol,
  });
  const rows: unknown[] = [];
  for (let h = 0; h < 24; h++) for (let q = 0; q < 4; q++) rows.push(row("2026-06-22", h * 4 + q, "60", "100")); // a Monday
  // Hour 8 on a second Monday: slower and busier, so speed is weighted by volume.
  for (let q = 0; q < 4; q++) rows.push(row("2026-06-15", 32 + q, "40", "300"));
  for (let q = 0; q < 4; q++) rows.push(row("2026-06-27", 36 + q, "70", "50")); // a Saturday, 09:00
  rows.push(row("2026-06-22", 5, "", "")); // not measured
  const [p] = buildProfiles(rows, sites);
  assert.equal(p.id, "7");
  assert.equal(p.bearing, 0);
  assert.equal(p.mph[3], 60);
  assert.equal(p.flow[3], 400); // four slots of 100 per 15 minutes is 400 an hour
  assert.equal(p.mph[8], 45); // 8 slots: 4 at 60 mph x 100 and 4 at 40 mph x 300, weighted by volume
  assert.equal(p.flow[8], 800); // 1600 vehicles over 8 slots, times 4
  assert.equal(p.mph[24 + 9], 70); // the Saturday
  assert.equal(p.flow[24 + 9], 200);
  assert.equal(p.mph[5], 60); // the empty row did not count against hour 5
  assert.equal(p.mph[24 + 3], null); // nothing measured on a weekend at 03:00
});

test("slotAt uses UK local time and weekday against weekend", () => {
  assert.equal(slotAt(new Date("2026-12-21T08:30:00Z")), 8); // Monday, GMT
  assert.equal(slotAt(new Date("2026-07-04T08:30:00Z")), 24 + 9); // Saturday, BST is an hour ahead
});
