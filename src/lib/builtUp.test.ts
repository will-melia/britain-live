import assert from "node:assert/strict";
import { test } from "node:test";
import { BuiltUpMap, type Pt } from "./builtUp.ts";

const x0 = 0.5;
const y0 = 0.33;
const u = 1 / 2 ** 19; // one landuse cell
const rect = (a: number, b: number, c: number, d: number): Pt[] => [[x0 + a * u, y0 + b * u], [x0 + c * u, y0 + b * u], [x0 + c * u, y0 + d * u], [x0 + a * u, y0 + d * u]];
const at = (a: number, b: number) => [x0 + a * u, y0 + b * u] as const;

test("points inside a landuse polygon, and one cell round it, are built-up; further off is not", () => {
  const m = new BuiltUpMap();
  m.addTile("a", [[rect(0, 0, 20, 20)]], []);
  assert.equal(m.isBuiltUp(...at(10, 10)), true);
  assert.equal(m.isBuiltUp(...at(-0.5, 10)), true, "a road along the edge of the polygon");
  assert.equal(m.isBuiltUp(...at(20.5, 10)), true);
  assert.equal(m.isBuiltUp(...at(-5, 10)), false);
  assert.equal(m.isBuiltUp(...at(10, 40)), false);
});

test("a hole in a polygon is not filled", () => {
  const m = new BuiltUpMap();
  m.addTile("a", [[rect(0, 0, 40, 40), rect(10, 10, 30, 30)]], []);
  assert.equal(m.isBuiltUp(...at(2, 2)), true);
  assert.equal(m.isBuiltUp(...at(20, 20)), false, "the middle of the hole is more than a cell from the edge");
});

test("a dense cluster of buildings makes a built-up area where no landuse is mapped, a few do not", () => {
  const m = new BuiltUpMap();
  const b = 1 / 2 ** 18;
  const few: Pt[] = Array.from({ length: 4 }, (_, i) => [x0 + i * 0.1 * b, y0] as Pt);
  const many: Pt[] = Array.from({ length: 12 }, (_, i) => [x0 + 5 * b + i * 0.1 * b, y0] as Pt);
  m.addTile("few", [], few);
  assert.equal(m.isBuiltUp(x0, y0), false);
  m.addTile("many", [], many);
  assert.equal(m.isBuiltUp(x0 + 5 * b, y0), true);
  assert.equal(m.isBuiltUp(x0 + 50 * b, y0), false);
});

test("a tile is only added once, and the map forgets everything on clear", () => {
  const m = new BuiltUpMap();
  assert.equal(m.addTile("a", [[rect(0, 0, 20, 20)]], []), true);
  assert.equal(m.addTile("a", [], []), false);
  assert.equal(m.hasTile("a"), true);
  m.clear();
  assert.equal(m.isBuiltUp(...at(10, 10)), false);
  assert.equal(m.hasTile("a"), false);
});

test("a polygon the size of a region is skipped, not filled cell by cell", () => {
  const m = new BuiltUpMap();
  m.addTile("big", [[[[0.4, 0.3], [0.6, 0.3], [0.6, 0.4], [0.4, 0.4]]]], []);
  assert.equal(m.isBuiltUp(0.5, 0.35), false);
});
