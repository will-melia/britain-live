import assert from "node:assert/strict";
import { test } from "node:test";
import { darkness, lightPhase, luxForElevation, sunElevation } from "./sun.ts";

test("London midday on the winter solstice: low sun, about 15 degrees", () => {
  const e = sunElevation(new Date("2026-12-21T12:00:00Z"), 51.5, -0.12);
  assert.ok(e > 14 && e < 16, `got ${e}`);
});

test("London midday on the summer solstice: about 62 degrees", () => {
  const e = sunElevation(new Date("2026-06-21T12:00:00Z"), 51.5, -0.12);
  assert.ok(e > 61 && e < 63, `got ${e}`);
});

test("London at midnight in December is well below the horizon", () => {
  const e = sunElevation(new Date("2026-12-15T00:00:00Z"), 51.5, -0.12);
  assert.ok(e < -50, `got ${e}`);
  assert.equal(lightPhase(e), "Night");
  assert.equal(darkness(e), 1);
});

test("lux falls with elevation and hits the anchors", () => {
  assert.ok(Math.abs(luxForElevation(0) - 400) < 1);
  assert.ok(Math.abs(luxForElevation(-6) - 3.4) < 0.01);
  assert.ok(luxForElevation(30) > luxForElevation(10));
  assert.ok(luxForElevation(-30) < 0.01);
});

test("darkness is 0 in day, 1 at night, monotonic", () => {
  assert.equal(darkness(30), 0);
  assert.equal(darkness(-20), 1);
  assert.ok(darkness(-3) < darkness(-8));
});
