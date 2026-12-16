import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTrains, toTrains } from "./trainsParse.ts";

const now = Date.parse("2026-12-16T10:00:00Z");
const row = (vehicleId: string, lineId: string, stationName: string, expectedArrival: string) => ({
  vehicleId,
  lineId,
  lineName: lineId,
  modeName: "tube",
  stationName,
  expectedArrival,
});

test("one entry per line and vehicle, at its next station", () => {
  const trains = toTrains(
    [
      row("014", "district", "Temple Underground Station", "2026-12-16T10:05:00Z"),
      row("014", "district", "Stepney Green Underground Station", "2026-12-16T10:01:00Z"),
      row("014", "district", "Left Behind", "2026-12-16T09:50:00Z"),
      row("014", "central", "Bank Underground Station", "2026-12-16T10:02:00Z"),
      row("000", "central", "Unknown", "2026-12-16T10:02:00Z"),
    ],
    now,
  );
  assert.deepEqual(
    trains.map((t) => [t.line, t.id, t.nextStation]),
    [
      ["central", "014", "Bank"],
      ["district", "014", "Stepney Green"],
    ],
  );
  assert.match(formatTrains(trains, "2026-12-16T09:59:30Z", now), /2 trains \(tube 2\), data 30s old[\s\S]*next Bank \(in 2 min\)/);
});
