import assert from "node:assert/strict";
import { test } from "node:test";
import { placeNationalTrain, stationsByStanox, timing, trainKind } from "./nationalTrainPlaces.ts";
import { applyMovements, type Links, type NationalTrain } from "./nationalTrainsParse.ts";

const item = (stanox: string, tiploc: string) =>
  `<ns2:TSDBDataItem><ns2:NLCStanoxCode>${stanox}</ns2:NLCStanoxCode><ns2:NLCTiplocCode>${tiploc}</ns2:NLCTiplocCode>` +
  `<ns2:NLCCrsCode>${tiploc === "JCN" ? " " : tiploc}</ns2:NLCCrsCode></ns2:TSDBDataItem>`;
// Three stations running west to east, with a junction (no station) between B and C.
const stations = stationsByStanox([item("1", "AAA"), item("2", "BBB"), item("9", "JCN"), item("3", "CCC")].join(""), {
  AAA: [52, -2, "Ayton"],
  BBB: [52, -1.9, "Beeton"],
  CCC: [52, -1.8, "Seaton"],
});

const trains = new Map<string, NationalTrain>();
const links: Links = new Map();
const report = (id: string, loc: string, next: string, event: string, at: number, mins = "") =>
  applyMovements(
    trains,
    JSON.stringify({
      header: { msg_type: "0003", msg_queue_timestamp: String(at) },
      body: {
        train_id: id,
        loc_stanox: loc,
        next_report_stanox: next,
        next_report_run_time: mins,
        event_type: event,
        toc_id: "25",
      },
    }),
    links,
  );
const place = (id: string) => placeNationalTrain(trains.get(id)!, stations, links, 10_000);

test("a train that has arrived is at that station, heading for the next", () => {
  report("001A01XX01", "1", "2", "ARRIVAL", 1000);
  const train = place("001A01XX01")!;
  assert.equal(train.current, "Ayton");
  assert.equal(train.leg!.from.code, "AAA");
  assert.equal(train.next, "Beeton");
  assert.equal(train.leg!.state, "start");
  assert.equal(train.leg!.to.name, "Beeton");
});

test("past a junction it stays at the previous station, facing the station beyond", () => {
  report("002B02XX02", "2", "9", "DEPARTURE", 1000);
  report("002B02XX02", "9", "3", "DEPARTURE", 2000);
  const train = place("002B02XX02")!;
  assert.equal(train.atStation, false);
  assert.equal(train.current, null);
  assert.equal(train.previous, "Beeton");
  assert.equal(train.next, "Seaton");
  assert.equal(train.lon, -1.9);
  assert.equal(train.leg!.state, "moving");
  assert.equal(train.leg!.leftAt, 1000); // when it left Beeton, not when it passed the junction
});

test("running times over several hops say when it reaches the next station", () => {
  report("006F06XX06", "9", "3", "DEPARTURE", 1000, "3");
  report("007G07XX07", "2", "9", "DEPARTURE", 60_000, "2");
  const leg = place("007G07XX07")!.leg!;
  assert.equal(leg.arriveAt, 60_000 + 5 * 60_000);
  assert.deepEqual(timing(leg, 6000, 120_000), { runSec: 300, dueSec: 240 });
  // With no running time it is judged on distance.
  assert.deepEqual(timing({ ...leg, arriveAt: null }, 6000, 60_000), { runSec: 300, dueSec: 300 });
});

test("the next station is found through a junction other trains have passed", () => {
  report("003C03XX03", "2", "9", "DEPARTURE", 1000);
  assert.equal(place("003C03XX03")!.next, "Seaton");
});

test("with no station ahead it carries on away from the one before", () => {
  report("004D04XX04", "1", "2", "DEPARTURE", 1000);
  report("004D04XX04", "2", "", "ARRIVAL", 2000);
  const train = place("004D04XX04")!;
  assert.equal(train.previous, "Ayton");
  assert.equal(train.next, null);
  assert.equal(train.leg!.state, "end");
  assert.equal(train.leg!.from.name, "Ayton");
});

test("a train only ever seen at a junction is not placed", () => {
  report("005E05XX05", "9", "3", "DEPARTURE", 1000);
  assert.equal(place("005E05XX05"), null);
});

test("headcode class", () => {
  assert.equal(trainKind("1A01"), "passenger");
  assert.equal(trainKind("6M45"), "freight");
  assert.equal(trainKind("5Z99"), "other");
});
