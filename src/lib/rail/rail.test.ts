import assert from "node:assert/strict";
import { test } from "node:test";
import { createNetwork, railNetwork, type RailData } from "./network.ts";
import { metres, positionAt } from "./position.ts";

// A small made-up network, in 1e-5 degrees. West - Junction - East is a straight line along 52N.
// A branch leaves the junction eastwards and curves north to North. Around the junction the only
// way between East and North is to reverse.
const data: RailData = {
  nodes: [
    [0, 5200000], // 0 West
    [10000, 5200000], // 1 junction
    [20000, 5200000], // 2 East
    [20000, 5205000], // 3 North
  ],
  edges: [
    [0, 1, 0],
    [1, 2, 0],
    // Leaves the junction nearly straight on, then bends north.
    [1, 3, 0, 2000, 200, 6000, 2800],
  ],
  stations: [
    { name: "West", crs: "WST", at: [0, 5200000], nodes: [0] },
    { name: "East", crs: "EST", at: [20000, 5200000], nodes: [2] },
    { name: "North Rail Station", crs: "NTH", tiploc: "NORTHJN", at: [20000, 5205000], nodes: [3] },
  ],
};
const net = createNetwork(data);
const near = (a: number, b: number, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);

test("finds stations by name, CRS or TIPLOC", () => {
  for (const q of ["north", "NTH", "northjn", "North Station", "North (London)", "North ELL"]) assert.equal(net.findStation(q)?.crs, "NTH", q);
  assert.equal(net.findStation("Nowhere"), null);
});

test("follows the track between stops and reports stops it does not know", () => {
  const { path, skipped } = net.trainPath([
    { station: "West", time: 0 },
    { station: "Atlantis", time: 50_000 },
    { station: "North", time: 100_000 },
  ]);
  assert.deepEqual(skipped, ["Atlantis"]);
  // West, junction, the two bend points, North.
  assert.equal(path.coords.length, 5);
  assert.deepEqual(path.coords[0], [0, 52]);
  assert.deepEqual(path.coords[4], [0.2, 52.05]);

  const start = positionAt(path, 0)!;
  near(start.bearing, 90, 0.1);
  // Half way in time is half way along the track, not half way as the crow flies.
  const mid = positionAt(path, 50_000)!;
  near(metres([0, 52], [0.1, 52]) + metres([0.1, 52], mid.at), path.dist[4] / 2, 1);
  assert.equal(positionAt(path, -1), null);
  assert.equal(positionAt(path, 100_001), null);
});

test("places a carriage behind the front, on the track", () => {
  const { path } = net.trainPath([
    { station: "West", time: 0 },
    { station: "North", time: 100_000 },
  ]);
  // The front is on the branch; a point far enough behind is still on the straight, heading east.
  const front = positionAt(path, 100_000)!;
  const rear = positionAt(path, 100_000, path.dist[4] - 1000)!;
  assert.deepEqual(front.at, [0.2, 52.05]);
  assert.equal(rear.at[1], 52);
  near(rear.bearing, 90, 0.1);
});

test("waits at a stop until it departs", () => {
  const { path } = net.trainPath([
    { station: "West", time: 0 },
    { station: "East", time: 10_000, depart: 20_000 },
    { station: "West", time: 30_000 },
  ]);
  assert.deepEqual(positionAt(path, 10_000)!.at, [0.2, 52]);
  assert.deepEqual(positionAt(path, 19_000)!.at, [0.2, 52]);
  near(positionAt(path, 25_000)!.at[0], 0.1);
  near(positionAt(path, 25_000)!.bearing, 270, 0.1);
});

test("prefers the track that runs its way", () => {
  // Two tracks between the same stations: the straight one normally carries eastbound trains.
  const double = createNetwork({
    nodes: [[0, 5200000], [20000, 5200000]],
    edges: [
      [0, 1, 1],
      [0, 1, -1, 10000, 10],
    ],
    stations: [data.stations[0], { ...data.stations[1], nodes: [1] }],
  });
  const lats = (from: string, to: string) =>
    double.trainPath([{ station: from, time: 0 }, { station: to, time: 1 }]).path.coords.map((c) => c[1]);
  assert.deepEqual(lats("West", "East"), [52, 52]);
  assert.deepEqual(lats("East", "West"), [52, 52.0001, 52]);
});

test("keeps Underground trains on Underground track", () => {
  // Same-named stations on two networks, side by side but not joined.
  const two = createNetwork({
    nodes: [[0, 5200000], [20000, 5200000], [0, 5200100], [20000, 5200100]],
    edges: [
      [0, 1, 0],
      [2, 3, 0],
    ],
    metro: [1],
    stations: [
      { name: "Alpha", crs: "ALP", at: [0, 5200000], nodes: [0] },
      { name: "Beta", crs: "BET", at: [20000, 5200000], nodes: [1] },
      { name: "Alpha", metro: true, at: [0, 5200100], nodes: [2] },
      { name: "Beta", metro: true, at: [20000, 5200100], nodes: [3] },
    ],
  });
  const stops = [{ station: "Alpha", time: 0 }, { station: "Beta", time: 1 }];
  assert.equal(two.trainPath(stops).path.coords[0][1], 52);
  assert.equal(two.trainPath(stops, { metro: true }).path.coords[0][1], 52.001);
});

test("arrives on the platform that the next leg can leave from", () => {
  // Middle has two platforms. The straight, shorter one is a dead end; only the loop goes on.
  const loop = createNetwork({
    nodes: [[0, 5200000], [10000, 5200000], [10000, 5200020], [20000, 5200000]],
    edges: [
      [0, 1, 0],
      [0, 2, 0, 1000, 20],
      [2, 3, 0, 9000, -20],
    ],
    stations: [data.stations[0], { name: "Middle", crs: "MID", at: [10000, 5200000], nodes: [1, 2] }, { ...data.stations[1], nodes: [3] }],
  });
  const { path, skipped } = loop.trainPath(["West", "Middle", "East"].map((station, i) => ({ station, time: i })));
  assert.deepEqual(skipped, []);
  assert.ok(path.coords.every((c, i) => i === 0 || c[0] > path.coords[i - 1][0]), "never doubles back");
  assert.deepEqual(positionAt(path, 1)!.at, [0.1, 52.0002]);
});

test("real network: London to York follows the East Coast Main Line", () => {
  const stops = ["London Kings Cross", "Peterborough", "York"].map((station, i) => ({ station, time: i }));
  const { path, skipped } = railNetwork().trainPath(stops);
  assert.deepEqual(skipped, []);
  const km = path.dist[path.dist.length - 1] / 1000;
  assert.ok(km > 295 && km < 310, `${km} km, expected about 303`);
});

test("picks the namesake that fits the journey, even for the first stop", () => {
  const namesakes = createNetwork({
    ...data,
    stations: [
      { name: "West", at: [900000, 5300000], nodes: [2] },
      { name: "London West", crs: "LWS", at: [0, 5200000], nodes: [0] },
      data.stations[1],
    ],
  });
  const { path } = namesakes.trainPath([{ station: "West", time: 0 }, { station: "East", time: 1 }]);
  assert.deepEqual(path.coords[0], [0, 52]);
});

test("real network: names written either way round, and the Cumbrian coast is unbroken", () => {
  const net = railNetwork();
  assert.equal(net.findStation("London Charing Cross")?.crs, "CHX");
  assert.equal(net.findStation("Waterloo", [[[-0.11, 51.5]]])?.crs, "WAT");
  const stops = ["Whitehaven", "Corkickle"].map((station, i) => ({ station, time: i }));
  const { path } = net.trainPath(stops);
  assert.ok(path.dist[path.dist.length - 1] < 3000);
});

test("copes with untidy input: order, bad times and an unreachable first stop", () => {
  const island = createNetwork({
    nodes: [...data.nodes, [90000, 5200000], [91000, 5200000]],
    edges: [...data.edges, [4, 5, 0]],
    stations: [...data.stations, { name: "Island", crs: "ISL", at: [90000, 5200000], nodes: [4] }],
  });
  const { path, skipped } = island.trainPath([
    { station: "Island", time: 0 },
    { station: "East", time: 20_000, depart: 1_000 },
    { station: "West", time: 10_000 },
    { station: "North", time: Number.NaN },
  ]);
  assert.deepEqual(skipped, ["North", "Island"]);
  assert.deepEqual(path.keys.map(([time]) => time), [10_000, 20_000, 20_000]);
  assert.deepEqual(path.coords[0], [0, 52]);
  assert.equal(positionAt(path, Number.NaN), null);
});

test("real network: full TfL names, and the Newport on the way to Cardiff", () => {
  const net = railNetwork();
  for (const name of ["Oxford Circus Underground Station", "Canary Wharf DLR Station", "Wimbledon Tram Stop"])
    assert.ok(net.findStation(name), name);
  const stops = ["RDG", "Newport (South Wales)", "Cardiff Central"].map((station, i) => ({ station, time: i }));
  const { path } = net.trainPath(stops);
  assert.ok(path.dist[path.dist.length - 1] < 200_000);
});

test("real network: a station where lines cross without joining still serves each line", () => {
  const stops = ["Canning Town", "Royal Victoria"].map((station, i) => ({ station, time: i }));
  const { path } = railNetwork().trainPath(stops, { metro: true });
  assert.ok(path.dist[path.dist.length - 1] < 3000);
});
