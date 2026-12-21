import assert from "node:assert/strict";
import test from "node:test";
import { keepGroundCache, paintsGround } from "./terrainCache.ts";

const layers = [
  { type: "symbol", source: "trains" },
  { type: "circle", source: "incidents" },
  { type: "line", source: "rail" },
  { type: "symbol", source: "rail" },
  { type: "background" },
];

test("icon and circle sources do not repaint the ground; line and fill sources do", () => {
  assert.equal(paintsGround("trains", layers), false);
  assert.equal(paintsGround("incidents", layers), false);
  assert.equal(paintsGround("rail", layers), true);
  assert.equal(paintsGround("nothing", layers), false);
});

test("MapLibre's terrain handler is called only for data that can change the ground", () => {
  const seen: string[] = [];
  const map = {
    style: { _layers: Object.fromEntries(layers.map((l, i) => [String(i), l])) },
    _handleTerrainDataEvent: (e: { sourceId?: string; dataType: string }) => void seen.push(e.sourceId ?? e.dataType),
  };
  keepGroundCache(map as never);
  const handle = map._handleTerrainDataEvent as unknown as (e: object, terrainSourceId: string) => void;
  const send = (dataType: string, sourceId?: string) => handle({ dataType, sourceId, tile: {} }, "dem");
  send("source", "trains");
  send("source", "rail");
  send("source", "dem"); // the terrain's own source
  send("style");
  assert.deepEqual(seen, ["rail", "dem", "style"]);
});
