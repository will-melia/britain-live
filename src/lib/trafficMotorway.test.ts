// A motorway through a town: its cars are gone in half a minute, the streets' stay. It must still be as busy as
// measured, without cars appearing in view.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { pointAt, Traffic } from "./trafficSim.ts";

const tile = { z: 14, x: 8100, y: 5300 };
const n = 2 ** tile.z;
const x0 = (tile.x + 0.5) / n; // the middle of the tile
const y0 = (tile.y + 0.5) / n;
const lat0 = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y0))) * 180) / Math.PI;
const lon0 = x0 * 360 - 180;
const M_LAT = 1 / 111320;
const M_LON = M_LAT / Math.cos((lat0 * Math.PI) / 180);
const road = (cls: string, oneway: number, a: [number, number], b: [number, number]): RoadFeature => ({
  cls,
  oneway,
  ramp: 0,
  coords: [a, b].map(([e, north]): [number, number] => [lon0 + e * M_LON, lat0 + north * M_LAT]),
  tile,
});

function town(): RoadFeature[] {
  const out: RoadFeature[] = [];
  // Two carriageways, in pieces as tiles cut them.
  for (let e = -700; e < 700; e += 100) {
    out.push(road("motorway", 1, [e, 0], [e + 100, 0]));
    out.push(road("motorway", 1, [-e, 40], [-e - 100, 40]));
  }
  // Streets to either side, not joined to it.
  for (const north of [-500, -400, -300, -200, -100, 150, 250, 350, 450]) out.push(road("tertiary", 0, [-500, north], [500, north]));
  return out;
}

const seeded = (seed: number) => {
  let a = seed;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};

test("measured motorway traffic arriving after the first fill builds up in view, and stays, with nothing popping in", () => {
  const net = buildNetwork(town());
  const t = new Traffic(seeded(3));
  const perM = net.roads[0].perM;
  const region = { x: mercX(lon0), y: mercY(lat0), radiusM: 600 };
  const seen = 200; // metres round the middle that are on screen
  const onScreen = (x: number, y: number) => Math.hypot(x - region.x, y - region.y) < seen * perM;
  const offScreen = (x: number, y: number) => !onScreen(x, y);
  t.setNetwork(net, region);
  for (let i = 0; i < 3; i++) t.maintain(region, offScreen); // the first fill, which may go anywhere
  const known = new Set(t.cars);
  const measured = 35; // cars per km each way, as on the M56 at midday
  for (const r of net.roads)
    if (r.cls === "motorway") Object.assign(r, { density: measured, timed: true });
  const target = 2 * measured * ((2 * seen) / 1000); // both carriageways across the view
  let popped = 0;
  let sum = 0;
  let samples = 0;
  for (let i = 0; i < 3600; i++) {
    const now = i * 0.05;
    if (i % 12 === 0) {
      t.maintain(region, offScreen);
      for (const c of t.cars) {
        if (known.has(c)) continue;
        known.add(c);
        const p = pointAt(c.road, c.s, [0, 0]);
        if (onScreen(p[0], p[1])) popped++;
      }
    }
    t.step(0.05);
    if (now < 30 || i % 20) continue;
    sum += t.cars.filter((c) => c.road.cls === "motorway" && onScreen(...pointAt(c.road, c.s, [0, 0]))).length;
    samples++;
  }
  assert.equal(popped, 0, "no car may appear in view");
  const mean = sum / samples;
  assert.ok(mean > target * 0.7 && mean < target * 1.3, `${mean.toFixed(1)} motorway cars in view, ${target} measured`);
});
