import assert from "node:assert/strict";
import { test } from "node:test";
import { BUS_AREA, clipToTile, inBusArea, parseLineIds, parseRouteSequence, simplify, tileX, tileY } from "./busRoutesParse.ts";

test("line ids: night and school routes left out, lowest numbers first", () => {
  const body = ["c1", "24", "n24", "601", "3", "el1", "24", "bad id!"].map((id) => ({ id }));
  assert.deepEqual(parseLineIds(body), ["3", "24", "c1", "el1"]);
  assert.throws(() => parseLineIds({}));
  assert.throws(() => parseLineIds([]));
});

test("a route sequence gives one path per direction, and each stop once", () => {
  const out = [[-0.13, 51.5], [-0.129, 51.5], [-0.128, 51.5], [-0.128, 51.501]];
  const back = [...out].reverse();
  const body = {
    lineStrings: [JSON.stringify([out]), JSON.stringify([back]), JSON.stringify([out]), "not json"],
    stopPointSequences: [
      { stopPoint: [{ id: "a", lat: 51.5, lon: -0.13 }, { id: "b", lat: 51.501, lon: -0.128 }] },
      { stopPoint: [{ id: "a", lat: 51.5, lon: -0.13 }, { id: "c" }] },
    ],
  };
  const line = parseRouteSequence("24", body);
  assert.equal(line.id, "24");
  assert.equal(line.paths.length, 2, "the repeated line and the broken one are dropped");
  assert.deepEqual(line.paths[0], [-0.13, 51.5, -0.128, 51.5, -0.128, 51.501], "the point on a straight stretch goes");
  assert.deepEqual(line.paths[1].slice(0, 2), [-0.128, 51.501]);
  assert.deepEqual(line.stops, [-0.13, 51.5, -0.128, 51.501]);
  assert.throws(() => parseRouteSequence("24", { lineStrings: [] }), /no route line/);
});

test("simplify keeps corners", () => {
  assert.equal(simplify([[0, 51], [0.001, 51], [0.001, 51.001]]).length, 3);
});

test("a tile gets only the parts of the routes near it", () => {
  const x = tileX(-0.128);
  const y = tileY(51.508);
  const near = { id: "1", paths: [[-0.4, 51.508, -0.129, 51.508, -0.128, 51.508, 0.2, 51.508]], stops: [-0.128, 51.508, 0.2, 51.508] };
  const far = { id: "2", paths: [[-0.4, 51.4, -0.39, 51.4]], stops: [] };
  const got = clipToTile([near, far], x, y);
  assert.deepEqual(got.map((l) => l.id), ["1"]);
  assert.equal(got[0].paths.length, 1);
  assert.deepEqual(got[0].stops, [-0.128, 51.508]);
  assert.ok(inBusArea(x, y));
  assert.ok(!inBusArea(tileX(-2.2), tileY(53.5)), "Manchester");
  assert.ok(BUS_AREA.west < BUS_AREA.east);
});
