import assert from "node:assert/strict";
import { test } from "node:test";
import { TERRAIN_EXAGGERATION, VERTICAL_SCALE } from "./config.ts";
import { drawnHeightM } from "./drawnHeight.ts";

test("over sea level ground, height is scaled like the buildings", () => {
  assert.equal(drawnHeightM(1000, 0), 1000 * VERTICAL_SCALE);
});

test("over a mountain, only the gap above the ground gets the building scale", () => {
  const ground = 1000 * TERRAIN_EXAGGERATION;
  assert.equal(drawnHeightM(1200, ground), ground + 200 * VERTICAL_SCALE);
});

test("an altitude below the ground sits on the ground, not under it", () => {
  assert.equal(drawnHeightM(50, 300), 300);
});
