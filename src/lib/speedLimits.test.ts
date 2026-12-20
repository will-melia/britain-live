import assert from "node:assert/strict";
import { test } from "node:test";
import { BuiltUpMap } from "./builtUp.ts";
import { desiredSpeedMs, inWales, londonLevel, MPH, parseMaxspeed, roadLimit, vehicleCapMph, type LimitFacts } from "./speedLimits.ts";
import { buildNetwork, buildTileRoads, mercX, mercY, type RoadFeature } from "./trafficNetwork.ts";
import { VEHICLES } from "./trafficSim.ts";

// A road in the Surrey countryside unless said otherwise.
const facts = (over: Partial<LimitFacts> = {}): LimitFacts => ({
  cls: "primary",
  ramp: false,
  oneway: false,
  builtUp: false,
  lon: -0.4,
  lat: 51.2,
  ...over,
});
const mph = (over: Partial<LimitFacts>) => roadLimit(facts(over)).limitMph;

test("legal limits: motorway 70, dual carriageway 70, single carriageway 60 in the country", () => {
  assert.equal(mph({ cls: "motorway" }), 70);
  assert.equal(mph({ cls: "trunk", oneway: true }), 70);
  assert.equal(mph({ cls: "primary", expressway: true }), 70);
  for (const cls of ["trunk", "primary", "secondary", "tertiary", "minor", "service"]) assert.equal(mph({ cls }), 60, cls);
});

test("legal limits: 30 in a built-up area, 40 on its dual carriageways, never on a motorway", () => {
  for (const cls of ["trunk", "primary", "secondary", "tertiary", "minor", "service"]) assert.equal(mph({ cls, builtUp: true }), 30, cls);
  assert.equal(mph({ cls: "trunk", oneway: true, builtUp: true }), 40);
  assert.equal(mph({ cls: "motorway", builtUp: true }), 70);
});

test("legal limits: 20 on restricted roads in Wales, 30 on its A roads; 20 in central London and the City", () => {
  const cardiff = { lon: -3.18, lat: 51.485, builtUp: true };
  assert.ok(inWales(cardiff.lon, cardiff.lat));
  assert.equal(mph({ ...cardiff, cls: "minor" }), 20);
  assert.equal(mph({ ...cardiff, cls: "tertiary" }), 20);
  assert.equal(mph({ ...cardiff, cls: "primary" }), 30);
  assert.equal(mph({ lon: -3.18, lat: 51.485, cls: "minor", builtUp: false }), 60, "open country in Wales is 60");
  // Bristol is next to Wales and not in it.
  assert.ok(!inWales(-2.59, 51.45));
  assert.equal(mph({ lon: -2.59, lat: 51.45, cls: "minor", builtUp: true }), 30);
  // Central London: minor roads 20, main roads 30; the City 20 for all.
  const soho = { lon: -0.135, lat: 51.513 };
  assert.equal(londonLevel(soho.lon, soho.lat), 2);
  assert.equal(mph({ ...soho, cls: "minor" }), 20);
  assert.equal(mph({ ...soho, cls: "primary" }), 30);
  const city = { lon: -0.09, lat: 51.514 };
  assert.equal(londonLevel(city.lon, city.lat), 3);
  assert.equal(mph({ ...city, cls: "primary" }), 20);
  // Outer London counts as built-up whatever the tiles say, and is 30.
  assert.equal(londonLevel(-0.098, 51.376), 1);
  assert.equal(mph({ lon: -0.098, lat: 51.376, cls: "secondary" }), 30);
  assert.equal(mph({ lon: -0.098, lat: 51.376, cls: "motorway" }), 70);
});

test("slip roads are slower than the road they leave", () => {
  assert.ok(mph({ cls: "motorway", ramp: true }) < 70);
  assert.ok(mph({ cls: "trunk", ramp: true }) <= 40);
});

test("a limit the tile carries wins, in km/h by default and in mph when it says so", () => {
  assert.equal(parseMaxspeed("30 mph"), 30);
  assert.equal(parseMaxspeed("50"), 30); // 50 km/h is about 30 mph
  assert.equal(parseMaxspeed(100), 60);
  assert.equal(parseMaxspeed("signals"), null);
  assert.equal(parseMaxspeed(undefined), null);
  assert.equal(mph({ cls: "primary", maxspeed: "40 mph" }), 40);
});

test("traffic goes at the road's speed: never over the limit, and slower than it on narrow roads", () => {
  for (const cls of ["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"])
    for (const builtUp of [false, true]) {
      const r = roadLimit(facts({ cls, builtUp }));
      assert.ok(r.speed <= r.limitMph * MPH + 1e-9, `${cls} ${builtUp}`);
    }
  assert.ok(roadLimit(facts({ cls: "minor" })).speed < 60 * MPH, "nobody does 60 down a country lane");
  assert.ok(roadLimit(facts({ cls: "service" })).speed < 20 * MPH);
  assert.equal(roadLimit(facts({ cls: "motorway" })).speed, 70 * MPH);
  assert.equal(roadLimit(facts({ cls: "primary", oneway: true })).speed, 70 * MPH, "a rural dual carriageway");
});

test("a driver goes at the limit times their own factor: mostly under it, hardly ever more than 8% over", () => {
  for (const kind of ["hatchback", "saloon", "van", "bus", "lorry", "motorbike"] as const) {
    const [lo, hi] = VEHICLES[kind].speed;
    assert.ok(hi <= 1.12, `${kind} tops out at ${hi}`);
    assert.ok((lo + hi) / 2 <= 1.02, `${kind} is typically about at the limit or under it`);
  }
  for (const kind of ["hatchback", "saloon", "van"] as const) assert.ok(VEHICLES[kind].speed[1] <= 1.08);
  const motorway = roadLimit(facts({ cls: "motorway" }));
  const road = { ...motorway, cls: "motorway" };
  const top = desiredSpeedMs("hatchback", road) * VEHICLES.hatchback.speed[1];
  assert.ok(top <= 70 * MPH * 1.08 + 1e-9);
});

test("lorries are held to 56 mph on motorways and dual carriageways, 50 on single carriageways; buses are slower", () => {
  const motorway = { ...roadLimit(facts({ cls: "motorway" })), cls: "motorway" };
  const dual = { ...roadLimit(facts({ cls: "trunk", oneway: true })), cls: "trunk" };
  const single = { ...roadLimit(facts({ cls: "primary" })), cls: "primary" };
  assert.equal(vehicleCapMph("lorry", motorway), 56);
  assert.equal(vehicleCapMph("lorry", dual), 56);
  assert.equal(vehicleCapMph("lorry", single), 50);
  assert.ok(desiredSpeedMs("lorry", motorway) < desiredSpeedMs("hatchback", motorway));
  assert.ok((vehicleCapMph("bus", motorway) ?? 99) < 56);
  assert.ok(desiredSpeedMs("bus", single) < desiredSpeedMs("hatchback", single));
  assert.equal(vehicleCapMph("hatchback", motorway), null);
  // In a town the road's own speed is already lower than any cap.
  const town = { ...roadLimit(facts({ cls: "primary", builtUp: true })), cls: "primary" };
  assert.equal(desiredSpeedMs("lorry", town), town.speed);
});

// A road feature in the Surrey countryside.
const Z = 14;
const tileAt = (lon: number, lat: number) => ({ z: Z, x: Math.floor(mercX(lon) * 2 ** Z), y: Math.floor(mercY(lat) * 2 ** Z) });
const feature = (cls: string, lon0: number, lon1: number, lat: number, over: Partial<RoadFeature> = {}): RoadFeature => ({
  cls,
  oneway: 0,
  ramp: 0,
  coords: [[lon0, lat], [lon1, lat]],
  tile: tileAt(lon0, lat),
  ...over,
});

test("roads get their limit when built: built-up from the tiles' landuse, and dual carriageways and motorways are told apart", () => {
  const lat = 51.2;
  const f = feature("secondary", -0.4, -0.397, lat);
  const tile = f.tile;
  const country = buildTileRoads(tile, [f]);
  assert.equal(country[0].limitMph, 60);
  assert.equal(country[0].builtUp, false);
  // The same road with a residential landuse polygon beside it.
  const built = new BuiltUpMap();
  const cx = mercX(-0.3985);
  const cy = mercY(lat);
  const d = 0.0000015; // about 60 m
  built.addTile("t", [[[[cx - 20 * d, cy], [cx + 20 * d, cy], [cx + 20 * d, cy + 6 * d], [cx - 20 * d, cy + 6 * d]]]], []);
  const town = buildTileRoads(tile, [f], { builtUp: built });
  assert.equal(town[0].limitMph, 30);
  assert.equal(town[0].builtUp, true);
  assert.ok(Math.abs(town[0].speed - 30 * MPH) < 1e-9);
  // Dual carriageway: a one-way trunk.
  const dual = buildTileRoads(tile, [feature("trunk", -0.4, -0.397, lat, { oneway: 1 })]);
  assert.equal(dual[0].dual, true);
  assert.equal(dual[0].limitMph, 70);
  const net = buildNetwork([feature("motorway", -0.4, -0.397, lat)]);
  assert.equal(net.roads[0].limitMph, 70);
});
