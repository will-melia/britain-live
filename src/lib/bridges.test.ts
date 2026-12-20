import assert from "node:assert/strict";
import { test } from "node:test";
import { bridgeSpans, deckHeight } from "./bridges.ts";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";

const Z = 14;
const lat = 51.5;
const tileOf = (lon: number) => ({ z: Z, x: Math.floor(mercX(lon) * 2 ** Z), y: Math.floor(mercY(lat) * 2 ** Z) });
const road = (lon0: number, lon1: number, brunnel?: string): RoadFeature => ({
  cls: "primary",
  brunnel,
  oneway: 0,
  ramp: 0,
  coords: [[lon0, lat], [lon1, lat]],
  tile: tileOf(lon0),
});

test("a bridge between two ground roads is one span with an end at each", () => {
  const net = buildNetwork([road(-0.1, -0.099), road(-0.099, -0.098, "bridge"), road(-0.098, -0.097)]);
  const { spans, spanOf } = bridgeSpans(net);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].ends.length, 2);
  const bridge = net.roads.find((r) => r.bridge)!;
  assert.equal(spanOf.get(bridge), spans[0]);
  for (const r of net.roads.filter((r) => !r.bridge)) assert.equal(spanOf.get(r), undefined);
});

test("bridge pieces joined end to end are one span, ends only where it meets the ground", () => {
  const net = buildNetwork([
    road(-0.1, -0.099),
    road(-0.099, -0.0985, "bridge"),
    road(-0.0985, -0.098, "bridge"),
    road(-0.098, -0.097),
  ]);
  const { spans } = bridgeSpans(net);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].roads.length, 2);
  assert.equal(spans[0].ends.length, 2);
  const xs = spans[0].ends.map(([x]) => x).sort();
  assert.ok(Math.abs(xs[0] - mercX(-0.099)) < 1e-9 && Math.abs(xs[1] - mercX(-0.098)) < 1e-9);
});

test("a bridge meeting no ground road falls back to its loose ends", () => {
  const net = buildNetwork([road(-0.099, -0.098, "bridge")]);
  const { spans } = bridgeSpans(net);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].ends.length, 2);
});

test("the deck runs straight from one end's height to the other's, whatever the valley below", () => {
  const ends: [number, number][] = [[0, 0], [10, 0]];
  assert.equal(deckHeight(ends, [20, 30], 0, 0), 20);
  assert.equal(deckHeight(ends, [20, 30], 10, 0), 30);
  assert.ok(Math.abs(deckHeight(ends, [20, 30], 5, 0)! - 25) < 1e-9);
  assert.ok(Math.abs(deckHeight(ends, [20, 30], 2, 0)! - 22) < 1e-9);
  // An end with no height yet is left out; none at all gives no deck.
  assert.equal(deckHeight(ends, [null, 30], 5, 0), 30);
  assert.equal(deckHeight(ends, [null, null], 5, 0), null);
  assert.equal(deckHeight([], [], 5, 0), null);
});
