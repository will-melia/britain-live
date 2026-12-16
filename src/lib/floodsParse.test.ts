import assert from "node:assert/strict";
import { test } from "node:test";
import { joinLevels, parseAreas, parseFloods, parseStations } from "./floodsParse.ts";

const areas = parseAreas([{ notation: "A", lat: 52, long: -2 }, { notation: "B", lat: 53, long: -1 }]);

test("keeps warnings in force, most severe first, and drops those with no location", () => {
  const floods = parseFloods(
    [
      { floodAreaID: "A", severityLevel: 3, severity: "Flood alert", floodArea: { riverOrSea: "Severn" } },
      { floodAreaID: "B", severityLevel: 2, severity: "Flood warning" },
      { floodAreaID: "A", severityLevel: 4 },
      { floodAreaID: "missing", severityLevel: 1 },
    ],
    areas,
  );
  assert.deepEqual(floods.map((f) => [f.id, f.severity]), [["B", 2], ["A", 3]]);
  assert.equal(floods[1].water, "Severn");
});

test("joins the latest level to its station and drops old readings", () => {
  const station = (id: string) => ({
    lat: 52,
    long: -2,
    riverName: "River Test",
    label: id,
    measures: [{ "@id": id, parameter: "level", qualifier: "Stage", unitName: "m" }],
  });
  const stations = parseStations([station("fresh"), station("old")]);
  const now = Date.parse("2026-12-16T12:00:00Z");
  const levels = joinLevels(
    stations,
    [
      { measure: "fresh", value: 1.2, dateTime: "2026-12-16T11:45:00Z" },
      { measure: "old", value: 3, dateTime: "2026-12-10T11:45:00Z" },
    ],
    now,
    86_400_000,
  );
  assert.deepEqual(levels.map((l) => [l.name, l.value]), [["fresh", 1.2]]);
});
