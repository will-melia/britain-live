import assert from "node:assert/strict";
import { test } from "node:test";
import { formatEta, mergeShips, shipKind, toShips } from "./shipsParse.ts";

const NOW = Date.parse("2026-12-16T10:45:00Z");
const MAX_AGE = 30 * 60_000;

// Shape recorded from the Open Waters /v1/vessels response on 2026-12-16; values are made up.
const vessel = (over: Record<string, unknown> = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [-5.1, 49.9] },
  properties: {
    cog: 261.3, destination: "EXAMPLE PORT", heading: 261, kind: "vessel", mmsi: 235999999, name: "EXAMPLE TRADER",
    flag: "GB", callsign: "TEST1", imo: 9999999, length: 90, beam: 13, draught: 5.4, nav_status: 0, eta: "12-17 20:00",
    seen: "2026-12-16T10:39:35Z", sog: 8.7, source: "aishub", type: 70, ...over,
  },
});

test("reads a vessel", () => {
  assert.deepEqual(toShips([vessel()], NOW, MAX_AGE), [
    {
      mmsi: 235999999, name: "EXAMPLE TRADER", kind: "cargo", model: "cargo", lat: 49.9, lon: -5.1, knots: 8.7,
      course: 261.3, destination: "EXAMPLE PORT", seenAt: "2026-12-16T10:39:35.000Z",
      flag: "GB", callsign: "TEST1", imo: 9999999, lengthM: 90, widthM: 13, draughtM: 5.4,
      status: "Under way", eta: "17 Dec, 20:00", source: "AISHub",
    },
  ]);
});

test("drops AISStream, unknown sources, non-vessels and old positions", () => {
  const rows = [
    vessel({ source: "aisstream" }),
    vessel({ source: "something-new" }),
    vessel({ kind: "aton" }),
    vessel({ seen: "2026-12-16T09:00:00Z" }),
    null,
  ];
  assert.deepEqual(toShips(rows, NOW, MAX_AGE), []);
});

test("keeps volunteer stations and the newest position per ship", () => {
  const ships = toShips(
    [vessel({ source: "station:ed25519:abc", sog: 1 }), vessel({ seen: "2026-12-16T10:44:00Z", sog: 2 })],
    NOW,
    MAX_AGE,
  );
  assert.equal(ships.length, 1);
  assert.equal(ships[0].knots, 2);
});

test("handles AIS 'not available' values", () => {
  const [ship] = toShips([vessel({ heading: 511, cog: 360, sog: 102.3 })], NOW, MAX_AGE);
  assert.equal(ship.course, null);
  assert.equal(ship.knots, null);
  assert.equal(shipKind(null), "other");
});

test("keeps a ship's last allowed position until it is too old", () => {
  const previous = toShips([vessel()], NOW, MAX_AGE);
  assert.deepEqual(mergeShips(previous, [], NOW, MAX_AGE), previous);
  assert.deepEqual(mergeShips(previous, [], NOW + MAX_AGE, MAX_AGE), []);
});

test("points the arrow along the course travelled, then the heading", () => {
  assert.equal(toShips([vessel({ cog: 144, heading: 293 })], NOW, MAX_AGE)[0].course, 144);
  assert.equal(toShips([vessel({ cog: null, heading: 293 })], NOW, MAX_AGE)[0].course, 293);
});

test("leaves out details the ship has not set", () => {
  const [ship] = toShips([vessel({ imo: 0, length: 0, nav_status: 15, eta: "00-00 24:60", flag: "??" })], NOW, MAX_AGE);
  assert.deepEqual([ship.imo, ship.lengthM, ship.status, ship.eta, ship.flag], [null, null, "", "", ""]);
  assert.equal(formatEta("12-17 24:60"), "17 Dec");
});

test("drops a length no ship could have, along with its beam", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const feature = {
    geometry: { coordinates: [-0.12, 51.5] },
    properties: { kind: "vessel", source: "aishub", mmsi: 235000000, seen: "2026-12-16T11:59:00Z", length: 512, beam: 64 },
  };
  const [ship] = toShips([feature], now, 600_000);
  assert.deepEqual([ship.lengthM, ship.widthM], [null, null]);
});
