import assert from "node:assert/strict";
import { test } from "node:test";
import { metres, type LonLat } from "./rail/position.ts";
import { carriagePose, nationalModel, pointOnTrack, tflModel } from "./trainModels.ts";

test("every overland train has a model and the Underground has none", () => {
  assert.equal(tflModel("tube"), null);
  assert.equal(tflModel("overground"), "square");
  assert.equal(tflModel("elizabeth-line"), "city");
  assert.equal(tflModel("tram"), "tram");
  assert.equal(nationalModel("passenger", "1A23"), "bullet");
  assert.equal(nationalModel("passenger", "2D43"), "city");
  assert.equal(nationalModel("freight", "4M11"), "square");
  assert.equal(nationalModel("other", "5Z01"), "square");
});

// North for about 1.1 km, then east.
const corner: LonLat[] = [[0, 51], [0, 51.01], [0.016, 51.01]];

test("a point past either end carries straight on", () => {
  const before = pointOnTrack(corner, -100);
  assert.equal(before[0], 0);
  assert.ok(Math.abs(metres(before, corner[0]) - 100) < 0.5 && before[1] < 51);
  const after = pointOnTrack(corner, 5000);
  assert.ok(after[0] > 0.016);
  assert.ok(Math.abs(after[1] - 51.01) < 1e-9);
});

test("each carriage follows the track round a corner", () => {
  assert.equal(Math.round(carriagePose(corner, 500, 80).bearing), 0);
  assert.equal(Math.round(carriagePose(corner, 1600, 80).bearing), 90);
  const onCorner = carriagePose(corner, metres(corner[0], corner[1]), 80).bearing;
  assert.ok(onCorner > 30 && onCorner < 60);
});
