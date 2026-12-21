import assert from "node:assert/strict";
import { test } from "node:test";
import { annotate, BusRouteOverlay, followCost, routeHere, RouteIndex, routeKind, routesOnRoad } from "./busRouteMatch.ts";
import type { BusLine } from "./busRoutesParse.ts";
import { newBus } from "./busService.ts";
import { BusStopIndex } from "./busStops.ts";
import { buildTileRoads, joinTiles, mercX, mercY, unitsPerMetre, type Road, type RoadFeature } from "./trafficNetwork.ts";
import { Traffic, VEHICLES } from "./trafficSim.ts";

const Z = 14;
const lat = 51.5;
const perM = unitsPerMetre(mercY(lat));
const W = -0.13;
const lon = (m: number) => W + m / 69_300; // metres east
const north = (m: number) => lat + m / 111_200;
const tile = { z: Z, x: Math.floor(mercX(lon(10)) * 2 ** Z), y: Math.floor(mercY(lat) * 2 ** Z) };
const road = (points: [number, number][], over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls: "tertiary",
  oneway: 0,
  ramp: 0,
  coords: points.map(([e, n]) => [lon(e), north(n)]),
  tile,
  ...over,
});
// A route through these points, given as metres east and north.
const line = (id: string, points: [number, number][], stops: [number, number][] = []): BusLine => ({
  id,
  paths: [points.flatMap(([e, n]) => [lon(e), north(n)])],
  stops: stops.flatMap(([e, n]) => [lon(e), north(n)]),
});
const indexOf = (...lines: BusLine[]) => {
  const index = new RouteIndex();
  index.add(lines);
  return index;
};
const seeded = () => {
  let a = 4321;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 2 ** 32);
};
const length = (r: Road) => r.length;

// A long road heading east with a side road going north from part way along it: the main road is one line.
const MAIN = road([[0, 0], [500, 0]]);
const SIDE = road([[250, 0], [250, 200]]);

test("a road carries the routes that run along it, by direction, and not the ones crossing it", () => {
  const roads = buildTileRoads(tile, [MAIN, SIDE]);
  const main = roads.find((r) => length(r) > 400)!;
  const index = indexOf(line("east", [[0, 3], [500, 3]]), line("west", [[500, -3], [0, -3]]), line("cross", [[250, -200], [250, 200]]), line("far", [[0, 40], [500, 40]]));
  assert.deepEqual(routesOnRoad(index, main), { f: ["east"], b: ["west"] });
  const oneWay = buildTileRoads(tile, [road([[0, 0], [500, 0]], { oneway: 1 })])[0];
  assert.deepEqual(routesOnRoad(index, oneWay), { f: ["east"], b: [] });
});

test("stops take the numbers of the routes that call there", () => {
  const stops = new BusStopIndex();
  stops.addTile("t", [{ x: mercX(lon(300)), y: mercY(north(6)) }]);
  const roads = buildTileRoads(tile, [MAIN], { stops });
  annotate(joinTiles([roads]), indexOf(line("24", [[0, 0], [500, 0]], [[302, 5]]), line("9", [[0, 0], [500, 0]])), () => 1);
  assert.deepEqual(roads[0].busRoutes?.f.sort(), ["24", "9"]);
  assert.deepEqual(roads[0].stops?.find((s) => s.dir === 1)?.lines, ["24"]);
});

// One bus at the west end, heading east, with a route.
function drive(routes: BusLine[], route: string) {
  const roads = buildTileRoads(tile, [MAIN, SIDE]);
  const net = joinTiles([roads]);
  const t = new Traffic(seeded());
  t.busRoutes = indexOf(...routes);
  annotate(net, t.busRoutes, () => 1);
  t.setNetwork(net, { x: mercX(lon(250)), y: mercY(lat), radiusM: 2000 });
  const bus = t.cars[0];
  t.cars.length = 0;
  t.cars.push(bus);
  const main = roads.find((r) => length(r) > 400)!;
  Object.assign(bus, { kind: "bus", len: VEHICLES.bus.length, road: main, s: 60, dir: 1, lane: 1, v: 8, speedFactor: 1, next: undefined, prev: undefined, bus: newBus(route), boxes: undefined, waiting: undefined });
  return { t, bus, main };
}
const metresNorth = (r: Road, s: number) => {
  const i = r.cum.findIndex((c) => c >= s);
  return (mercY(lat) - r.ys[Math.max(0, i)]) / perM;
};

test("a bus on a route leaves the road part way, where its route turns off, and keeps its number", () => {
  const routes = [line("turn", [[0, 0], [250, 0], [250, 200]]), line("straight", [[0, 0], [500, 0]])];
  for (const [route, turns] of [["turn", true], ["straight", false]] as const) {
    const { t, bus, main } = drive(routes, route);
    let turned = false;
    let furthest = 0;
    for (let i = 0; i < 700; i++) {
      t.step(0.05);
      if (bus.road !== main && metresNorth(bus.road, bus.road.length) > 100) turned = true;
      if (bus.road === main) furthest = Math.max(furthest, bus.s);
      if (turned || furthest > 420) break;
    }
    assert.equal(turned, turns, route);
    if (turns) assert.ok(furthest < 256, `left at the junction, not ${furthest.toFixed(0)} m along`);
    assert.equal(bus.bus!.route, route);
  }
});

test("where the route leads somewhere with no road, the bus drives on as before and is never stuck", () => {
  const { t, bus } = drive([line("lost", [[0, 0], [150, 0], [200, -150]])], "lost");
  let moved = 0;
  let last = bus.s;
  for (let i = 0; i < 2400; i++) {
    t.step(0.05);
    moved += Math.abs(bus.s - last) < 20 ? Math.abs(bus.s - last) : 0;
    last = bus.s;
  }
  assert.ok(t.cars.includes(bus));
  assert.ok(moved > 500, `drove ${moved.toFixed(0)} m in two minutes`);
});

test("following looks ahead past a short piece of road", () => {
  const roads = buildTileRoads(tile, [road([[0, 0], [100, 0]]), road([[100, 0], [110, 0]]), road([[110, 0], [110, 150]]), road([[110, 0], [300, 0]])]);
  const net = joinTiles([roads]);
  const exits = (r: Road, dir: 1 | -1) =>
    net.roads.filter((o) => o !== r && dir === 1 && Math.abs(o.xs[0] - r.xs[r.xs.length - 1]) < perM).map((o) => ({ road: o, i: 0, dir: 1 as const, dot: 0 }));
  const stub = roads.find((r) => r.length < 15)!;
  assert.notEqual(followCost(indexOf(line("a", [[0, 0], [110, 0], [110, 150]])), "a", stub, 0, 1, exits), null);
  assert.equal(followCost(indexOf(line("a", [[0, 0], [110, 0], [110, -150]])), "a", stub, 0, 1, exits), null);
});

test("more routes, more buses; a road with none has few; no data changes nothing", () => {
  assert.equal(routeKind("hatchback", ["1"], true, false, 0.01), "bus");
  assert.equal(routeKind("hatchback", ["1"], true, false, 0.1), "hatchback");
  assert.equal(routeKind("hatchback", ["1", "2", "3", "4", "5"], true, false, 0.1), "bus");
  assert.equal(routeKind("bus", [], true, true, 0.5), "hatchback");
  assert.equal(routeKind("bus", [], true, false, 0.5), "bus", "still filling");
  assert.equal(routeKind("bus", undefined, true, true, 0.5), "bus");
});

test("the browser asks our server once per tile in London, again while part filled, and nowhere else", async () => {
  const asked: string[] = [];
  let complete = false;
  let changes = 0;
  const overlay = new BusRouteOverlay(
    () => changes++,
    async (url) => {
      asked.push(url);
      return Response.json({ routes: [line("24", [[0, 0], [500, 0]])], complete });
    },
  );
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const here = { x: mercX(lon(0)), y: mercY(lat), radiusM: 100 };
  overlay.request(here, 0);
  overlay.request(here, 1000);
  await settle();
  const first = asked.length;
  assert.ok(first >= 1 && asked.every((u) => u.startsWith("/api/bus-routes?x=")));
  assert.ok(changes > 0);
  // Roads in the tiles that have arrived are tagged; elsewhere they are left as they were.
  const here_ = buildTileRoads(tile, [MAIN]);
  const away = buildTileRoads({ z: Z, x: Math.floor(mercX(-2.24) * 2 ** Z), y: Math.floor(mercY(53.48) * 2 ** Z) }, [
    { ...MAIN, coords: [[-2.241, 53.48], [-2.239, 53.48]], tile: { z: Z, x: Math.floor(mercX(-2.24) * 2 ** Z), y: Math.floor(mercY(53.48) * 2 ** Z) } },
  ]);
  overlay.apply(joinTiles([here_, away]));
  assert.deepEqual(here_[0].busRoutes?.f, ["24"]);
  assert.equal(away[0].busRoutes, undefined, "outside London nothing changes");
  complete = true;
  overlay.request(here, 90_000);
  await settle();
  assert.equal(asked.length, first * 2);
  overlay.request(here, 300_000);
  overlay.request({ x: mercX(-2.24), y: mercY(53.48), radiusM: 2000 }, 300_000);
  await settle();
  assert.equal(asked.length, first * 2);
  assert.ok(overlay.full);
});

test("a route that joins a long road part way counts there, and a bus takes its number only where it runs", () => {
  const main = buildTileRoads(tile, [MAIN])[0];
  const index = indexOf(line("part", [[350, 0], [500, 0]]), line("cross", [[250, -200], [250, 200]]));
  annotate(joinTiles([[main]]), index, () => 1);
  assert.deepEqual(main.busRoutes?.f, ["part"]);
  assert.equal(routeHere(index, undefined, main, 100, 1, () => 0), undefined);
  assert.equal(routeHere(index, undefined, main, 400, 1, () => 0), "part");
});
