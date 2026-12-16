import assert from "node:assert/strict";
import { test } from "node:test";
import { placeTrain, type LineRoute } from "./trainPlaces.ts";
import type { Train } from "./trainsParse.ts";

const stop = (name: string, lon: number) => ({ name: `${name} Underground Station`, lat: 51.5, lon });
// A - B - C - D, with E merging into C.
const route: LineRoute = {
  stops: { a: stop("Alpha", 1), b: stop("Bravo", 2), c: stop("Charlie", 3), d: stop("Delta", 4), e: stop("Echo", 5) },
  routes: [["a", "b", "c", "d"], ["d", "c", "b", "a"], ["e", "c", "d"]],
};
const now = 1_000_000;
const train = (location: string, ...stops: [string, number][]) =>
  ({ id: "1", line: "Test", mode: "tube", platform: "", destination: "Delta", location, stops: stops.map(([id, secs]) => ({ id, at: now + secs * 1000 })) }) as Train;
const place = (t: Train, seen?: string) => placeTrain(t, "test", route, now, seen);

test("at a station: previous, current and next", () => {
  const p = place(train("At Platform", ["b", 10], ["c", 100]))!;
  assert.deepEqual([p.previous, p.current, p.next, p.lon], ["Alpha", "Bravo", "Charlie", 2]);
});

test("between stations: drawn at the one it left", () => {
  const said = place(train("Between Bravo and Charlie", ["c", 60], ["d", 200]))!;
  assert.deepEqual([said.previous, said.current, said.next, said.lon], ["Bravo", null, "Charlie", 2]);
  const worked = place(train("", ["b", 90], ["c", 200]))!;
  assert.deepEqual([worked.previous, worked.current, worked.next, worked.lon], ["Alpha", null, "Bravo", 1]);
});

test("a due time that has gone by moves the train on", () => {
  const stopped = place(train("Between Alpha and Bravo", ["b", -10], ["c", 60]))!;
  assert.deepEqual([stopped.current, stopped.next, stopped.location], ["Bravo", "Charlie", ""]);
  const gone = place(train("Between Alpha and Bravo", ["b", -50], ["c", 60]))!;
  assert.deepEqual([gone.previous, gone.current, gone.next, gone.dueSec], ["Bravo", null, "Charlie", 60]);
  // Nowhere further to go: it stays where TfL last put it.
  assert.equal(place(train("At Platform", ["d", -50]))!.current, "Delta");
});

test("where lines merge, only an earlier sighting says where it came from", () => {
  const unknown = place(train("", ["c", 90], ["d", 200]))!;
  assert.deepEqual([unknown.previous, unknown.placedAt, unknown.lon], [null, "next", 3]);
  assert.equal(place(train("", ["c", 90], ["d", 200]), "e")!.previous, "Echo");
});

test("station ids with no details are ignored, not fatal", () => {
  const gappy: LineRoute = { stops: route.stops, routes: [["ghost", "b", "c"]] };
  assert.equal(placeTrain(train("", ["b", 90]), "test", gappy, now)!.previous, null);
  assert.equal(placeTrain(train("", ["b", 90]), "test", gappy, now, "gone")!.previous, null);
});

test("a train not due for a long while is not drawn", () => {
  assert.equal(place(train("", ["b", 3600])), null);
  // Due "now" at its first station but not at the second for half an hour: not set off.
  assert.equal(place(train("", ["a", 5], ["b", 1800])), null);
  assert.equal(place(train("", ["a", -40], ["b", 1800])), null);
});
