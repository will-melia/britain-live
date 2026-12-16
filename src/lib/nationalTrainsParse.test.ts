import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMovements, dropStale, formatNationalTrains, parseCorpus, type NationalTrain } from "./nationalTrainsParse.ts";

const at = Date.parse("2026-12-16T16:00:00Z");
const msg = (type: string, body: Record<string, string>, queued = at) => ({
  header: { msg_type: type, msg_queue_timestamp: String(queued) },
  body,
});
const moved = {
  train_id: "512D43MR16", event_type: "DEPARTURE", loc_stanox: "51950", platform: " 1",
  variation_status: "LATE", timetable_variation: "3", next_report_stanox: "51951", next_report_run_time: "2",
};

test("keeps the latest movement, follows a change of id, drops cancelled and finished trains", () => {
  const trains = new Map<string, NationalTrain>();
  applyMovements(trains, JSON.stringify([msg("0003", moved), msg("0003", { ...moved, loc_stanox: "1" }, at - 1000)]));
  assert.equal(trains.get("512D43MR16")?.stanox, "51950");
  applyMovements(trains, JSON.stringify([msg("0007", { train_id: "512D43MR16", revised_train_id: "511A11MR16" })]));
  assert.deepEqual([...trains.keys()], ["511A11MR16"]);
  applyMovements(trains, JSON.stringify([msg("0002", { train_id: "511A11MR16" })]));
  applyMovements(trains, JSON.stringify([msg("0003", moved), msg("0003", { ...moved, train_terminated: "true" })]));
  applyMovements(trains, "not json");
  assert.equal(trains.size, 0);
});

test("drops trains not heard from", () => {
  const trains = new Map<string, NationalTrain>();
  applyMovements(trains, JSON.stringify([msg("0003", moved)]));
  dropStale(trains, at + 31 * 60_000, 30 * 60_000);
  assert.equal(trains.size, 0);
});

test("names places from CORPUS, preferring the station", () => {
  const item = (stanox: string, name: string, crs: string) =>
    `<ns2:TSDBDataItem><ns2:NLCDescription>${name}</ns2:NLCDescription><ns2:NLCCrsCode>${crs}</ns2:NLCCrsCode><ns2:NLCStanoxCode>${stanox}</ns2:NLCStanoxCode></ns2:TSDBDataItem>`;
  const places = parseCorpus(item("51950", "SOME SIDINGS", " ") + item("51950", "HIGHBURY &amp; ISLINGTON", "HHY"));
  assert.equal(places.get("51950")?.name, "Highbury & Islington");

  const trains = new Map<string, NationalTrain>();
  applyMovements(trains, JSON.stringify([msg("0003", moved)]));
  assert.match(
    formatNationalTrains([...trains.values()], places, at + 5000),
    /2D43 \| departed Highbury & Islington platform 1 \| 3 min late \| next location 51951 \(2 min\) \| 5s ago/,
  );
});
