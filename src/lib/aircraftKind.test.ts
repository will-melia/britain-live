import assert from "node:assert/strict";
import { test } from "node:test";
import { aircraftKind } from "./aircraftKind.ts";

test("type code decides", () => {
  assert.equal(aircraftKind("EC35", "A7"), "heli");
  assert.equal(aircraftKind("R44", null), "heli");
  assert.equal(aircraftKind("GLEX", "A3"), "bizjet");
  assert.equal(aircraftKind("AT76", "A2"), "turbo");
  assert.equal(aircraftKind("B789", "A5"), "wide");
  assert.equal(aircraftKind("EV97", "B4"), "light");
});

test("category decides for unlisted types", () => {
  assert.equal(aircraftKind("ZZZZ", "A7"), "heli");
  assert.equal(aircraftKind(null, "B2"), "balloon");
  assert.equal(aircraftKind(null, "B6"), "drone");
});

test("ground vehicles, towers and unknowns", () => {
  assert.equal(aircraftKind(null, "C2"), "vehicle");
  assert.equal(aircraftKind("TWR", null), null);
  assert.equal(aircraftKind(null, "C3"), null);
  assert.equal(aircraftKind(null, undefined), "narrow");
});
