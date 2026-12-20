import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNetwork, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { DEMAND_FLOOR, DEMAND_INDEX, demandAtWeekHour, trafficDemand, ukWeekHour } from "./trafficDemand.ts";
import { Traffic } from "./trafficSim.ts";

// Hours since Monday 00:00 for a day (0 = Monday) and a clock time.
const at = (day: number, hour: number) => day * 24 + hour;
const D = (day: number, hour: number) => demandAtWeekHour(at(day, hour));

test("the table is 7 days of 24 hours", () => {
  assert.equal(DEMAND_INDEX.length, 7);
  for (const d of DEMAND_INDEX) assert.equal(d.length, 24);
});

test("weekday rush hours peak, and the busiest hour of the week is 1", () => {
  const peak = Math.max(...Array.from({ length: 168 * 4 }, (_, i) => demandAtWeekHour(i / 4)));
  assert.ok(Math.abs(peak - 1) < 0.02, `peak ${peak}`);
  for (let day = 0; day < 5; day++) {
    assert.ok(D(day, 8.5) > 0.85, "morning peak, 08:00-09:00");
    assert.ok(D(day, 17.5) > 0.9, "evening peak, 17:00-18:00");
    assert.ok(D(day, 8.5) > D(day, 5.5) * 3, "morning peak far above the early hours");
    // Fridays have no distinct morning peak in the data (it matches the afternoon): Monday-Thursday only.
    if (day < 4) assert.ok(D(day, 8.5) > D(day, 12.5) * 1.1, "morning peak above the inter-peak");
    assert.ok(D(day, 16.5) > D(day, 12.5) * 1.1, "evening peak above the inter-peak");
  }
});

test("the small hours are a trough of 10-20% of the peak", () => {
  for (let day = 0; day < 5; day++) {
    const trough = Math.min(...Array.from({ length: 24 * 4 }, (_, i) => demandAtWeekHour(at(day, i / 4))));
    assert.ok(trough >= DEMAND_FLOOR && trough <= 0.2, `day ${day} trough ${trough}`);
    assert.ok(D(day, 3.5) < 0.2);
  }
});

test("weekends: later, flatter, Saturday midday hump, Sunday lower", () => {
  assert.ok(D(5, 12.5) > D(5, 8.5), "Saturday midday beats Saturday morning rush time");
  assert.ok(D(5, 8.5) < D(2, 8.5) * 0.7, "no weekend morning rush");
  assert.ok(D(5, 12.5) > D(6, 12.5), "Sunday lower than Saturday at midday");
  assert.ok(D(6, 17.5) < D(2, 17.5) * 0.8, "Sunday evening quieter than a weekday evening");
  // Flatter: the spread over 10:00-18:00 is smaller at the weekend.
  const spread = (day: number) => {
    const v = Array.from({ length: 33 }, (_, i) => D(day, 10 + i / 4));
    return Math.max(...v) - Math.min(...v);
  };
  assert.ok(spread(5) < spread(2), "Saturday daytime flatter than Wednesday");
  // Saturday and Sunday nights run later than weekday nights.
  assert.ok(D(5, 0.5) > D(2, 0.5) * 1.2);
});

test("interpolation is smooth: no jumps, no overshoot, and it wraps from Sunday night to Monday", () => {
  let worst = 0;
  for (let i = 0; i < 168 * 60; i++) {
    worst = Math.max(worst, Math.abs(demandAtWeekHour((i + 1) / 60) - demandAtWeekHour(i / 60)));
  }
  assert.ok(worst < 0.01, `largest one-minute change ${worst}`);
  // Passes through the hourly values (at the middle of each hour) and stays between neighbours.
  const idx = (d: number, h: number) => DEMAND_FLOOR + (1 - DEMAND_FLOOR) * (DEMAND_INDEX[d][h] / 212);
  assert.ok(Math.abs(D(2, 8.5) - idx(2, 8)) < 0.01);
  for (let i = 0; i < 168 * 10; i++) {
    const w = i / 10;
    const a = demandAtWeekHour(Math.floor(w - 0.5) + 0.5);
    const b = demandAtWeekHour(Math.floor(w - 0.5) + 1.5);
    const v = demandAtWeekHour(w);
    assert.ok(v >= Math.min(a, b) - 1e-9 && v <= Math.max(a, b) + 1e-9, `overshoot at ${w}`);
  }
  assert.ok(Math.abs(demandAtWeekHour(168 - 0.001) - demandAtWeekHour(0)) < 0.001, "wraps");
});

test("the hour is the UK wall clock, in both GMT and BST", () => {
  // Winter: UK = UTC. Monday 5 January 2026, 08:30.
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 0, 5, 8, 30)) - at(0, 8.5)) < 1e-9);
  // Summer: UK = UTC+1. Monday 6 July 2026, 07:30 UTC is 08:30 in London.
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 6, 6, 7, 30)) - at(0, 8.5)) < 1e-9);
  // The same UTC instant is a different UK hour either side of the clocks changing.
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 6, 6, 0, 0)) - at(0, 1)) < 1e-9);
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 0, 5, 0, 0)) - at(0, 0)) < 1e-9);
  // Late on Sunday UTC is already Monday in summer London.
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 6, 5, 23, 30)) - at(0, 0.5)) < 1e-9);
  // Spring forward, Sunday 29 March 2026: 00:59 UTC is 00:59 GMT, 01:00 UTC is 02:00 BST.
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 2, 29, 0, 59)) - at(6, 0 + 59 / 60)) < 1e-9);
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 2, 29, 1, 0)) - at(6, 2)) < 1e-9);
  // Midnight is hour 0, not 24.
  assert.ok(Math.abs(ukWeekHour(Date.UTC(2026, 0, 6, 0, 0)) - at(1, 0)) < 1e-9);
  // 08:30 UK is the same demand in summer and winter.
  assert.equal(trafficDemand(Date.UTC(2026, 0, 5, 8, 30)), trafficDemand(Date.UTC(2026, 6, 6, 7, 30)));
});

// A busy little road network, and the car count it fills to.
const lat = 51.5;
const feature = (i: number): RoadFeature => ({
  cls: "primary",
  oneway: 0,
  ramp: 0,
  coords: [[-0.1, lat + i * 0.0006], [-0.085, lat + i * 0.0006]],
  tile: { z: 14, x: Math.floor(mercX(-0.1) * 2 ** 14), y: Math.floor(mercY(lat) * 2 ** 14) },
});
const seeded = () => {
  let a = 777;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const region = { x: mercX(-0.0925), y: mercY(lat), radiusM: 3000 };

test("demand scales the car count; a drop retires cars off screen only, a rise adds them off screen", () => {
  const net = buildNetwork(Array.from({ length: 6 }, (_, i) => feature(i)));
  const t = new Traffic(seeded());
  t.setNetwork(net, region, () => false);
  t.maintain(region, () => false, 1);
  const full = t.cars.length;
  assert.ok(full >= 40, `enough cars to measure (${full})`);

  // Demand drops while everything is on screen: nothing pops.
  t.maintain(region, () => false, 0.2);
  assert.equal(t.cars.length, full, "no car removed while in view");
  // Once off screen they go, down to the new target and no further.
  t.maintain(region, () => true, 0.2);
  assert.ok(t.cars.length <= Math.round(full * 0.2) + 1 && t.cars.length >= Math.round(full * 0.2) - 1, `${t.cars.length} of ${full}`);

  // Demand jumps back up: only off-screen spawns, so a view that allows none stays as it is...
  const quiet = t.cars.length;
  t.maintain(region, () => false, 1);
  assert.equal(t.cars.length, quiet, "no on-screen pop-in");
  // ...and where spawning is allowed, it fills back towards the full count.
  t.maintain(region, () => true, 1);
  assert.ok(t.cars.length > full * 0.8, `${t.cars.length} of ${full}`);
});
