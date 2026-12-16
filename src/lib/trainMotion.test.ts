import assert from "node:assert/strict";
import { test } from "node:test";
import { alongTrack, fractionRun, legOf, legTimes, runSeconds } from "./trainMotion.ts";
import type { PlacedTrain } from "./trainPlaces.ts";
import type { Train } from "./trainsParse.ts";

const placed = (previousId: string | null, currentId: string | null, nextId: string | null, afterNextId: string | null = null) =>
  ({ previousId, currentId, nextId, afterNextId }) as PlacedTrain;

test("picks the stretch a train is on", () => {
  assert.deepEqual(legOf(placed("a", "b", "c")), { from: "b", to: "c", state: "start" });
  assert.deepEqual(legOf(placed("a", null, "b")), { from: "a", to: "b", state: "moving" });
  assert.deepEqual(legOf(placed("a", "b", null)), { from: "a", to: "b", state: "end" });
  assert.deepEqual(legOf(placed(null, null, "b", "c")), { from: "b", to: "c", state: "start" });
  assert.equal(legOf(placed(null, null, "b")), null);
});

test("times a stretch from what TfL predicts, less the stop", () => {
  const train = (gap: number) => ({ lineId: "x", stops: [{ id: "a", at: 0 }, { id: "b", at: gap * 1000 }] }) as Train;
  const times = legTimes([train(100), train(120), train(900)]);
  assert.equal(times.get("x|a|b"), 120);
  assert.equal(runSeconds(120, 5000), 100);
  assert.equal(runSeconds(undefined, 900), 100);
  assert.equal(runSeconds(30, 100), 40);
});

test("moves along the track as the due time nears, and points the way it runs", () => {
  assert.equal(fractionRun(50, 100), 0.5);
  assert.equal(fractionRun(500, 100), 0.05);
  assert.equal(fractionRun(-10, 100), 0.95);
  // East along 52N, then north.
  const track: [number, number][] = [[0, 52], [0.01, 52], [0.01, 52.01]];
  const early = alongTrack(track, 0.1);
  assert.ok(early.at[0] > 0 && early.at[0] < 0.01 && early.at[1] === 52);
  assert.ok(Math.abs(early.bearing - 90) < 1);
  const late = alongTrack(track, 1);
  assert.deepEqual(late.at, [0.01, 52.01]);
  assert.ok(Math.abs(late.bearing) < 1);
});
