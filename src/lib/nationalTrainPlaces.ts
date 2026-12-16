// Where to draw each National Rail train and which way it is heading. TRUST sends no
// coordinates, only location numbers: a train is drawn at the station it is at, or the one it
// last reported from. No imports but types, so node --test can load it.
import type { Links, NationalTrain } from "./nationalTrainsParse";

export type Station = { name: string; lat: number; lon: number; code?: string }; // code: CRS, like "EDB"
export type TiplocStations = Record<string, (number | string)[]>; // TIPLOC -> [lat, lon, name]

export type TrainKind = "passenger" | "freight" | "other";

export type PlacedNationalTrain = {
  key: string;
  headcode: string;
  kind: TrainKind;
  toc: string;
  atStation: boolean;
  previous: string | null; // station names
  current: string | null; // null between stations
  next: string | null; // null when it is not known
  lat: number;
  lon: number;
  leg: NationalLeg | null; // null when the direction is not known
  platform: string;
  variation: string;
  event: "arrived" | "departed";
  ageSec: number;
};

/** The stretch a train is on. It waits at the "start" or "end" of it, or is "moving" along it. */
export type NationalLeg = {
  from: Station;
  to: Station;
  state: "start" | "moving" | "end";
  leftAt: number; // ms, when a moving train was last reported at `from`
  arriveAt: number | null; // ms, when TRUST's running times put it at `to`; null if not known
};

const MAX_HOPS = 20; // junctions to look through for the next station
const MIN_RUN_SEC = 30;
const TYPICAL_METRES_PER_SEC = 20;
const TOP_METRES_PER_SEC = 56; // 125 mph

// CORPUS ties each location number to one or more TIPLOCs; NaPTAN says where the station
// TIPLOCs are.
export function stationsByStanox(corpusXml: string, tiplocs: TiplocStations): Map<string, Station> {
  const stations = new Map<string, Station>();
  const codes = new Map<string, string>();
  const field = (item: string, name: string) => item.match(new RegExp(`<(?:\\w+:)?${name}>([^<]*)<`))?.[1].trim() ?? "";
  for (const item of corpusXml.split(/<\/(?:\w+:)?TSDBDataItem>/)) {
    const stanox = field(item, "NLCStanoxCode");
    const found = tiplocs[field(item, "NLCTiplocCode")];
    const code = field(item, "NLCCrsCode");
    // The code may be on another of the location's entries than the one NaPTAN knows.
    if (stanox && code && !codes.has(stanox)) codes.set(stanox, code);
    if (stanox && found && !stations.has(stanox)) {
      const [lat, lon, name] = found;
      stations.set(stanox, { lat: Number(lat), lon: Number(lon), name: String(name) });
    }
  }
  for (const [stanox, station] of stations) station.code = codes.get(stanox);
  return stations;
}

// The class of a train is the first digit of its headcode.
export const trainKind = (headcode: string): TrainKind =>
  "129".includes(headcode[0]) ? "passenger" : "4678".includes(headcode[0]) ? "freight" : "other";

// The next station ahead. The next report is often a junction, so this follows where other
// trains went from there, and gives up where the line could go two ways. Also adds up the
// minutes TRUST gives for each hop.
function stationAhead(train: NationalTrain, here: Station, stations: Map<string, Station>, links: Links) {
  const passed = new Set(train.recent);
  let stanox = train.nextStanox;
  let mins = train.nextRunMins;
  for (let hop = 0; stanox && hop < MAX_HOPS; hop++) {
    const station = stations.get(stanox);
    if (station && station.name !== here.name) return { station, mins };
    passed.add(stanox);
    const onward = [...(links.get(stanox) ?? [])].filter(([s]) => !passed.has(s));
    if (onward.length !== 1) return null;
    const [[next, run]] = onward;
    mins = mins === null || run === null ? null : mins + run;
    stanox = next;
  }
  return null;
}

// How long a moving train takes over its stretch, and how long it has left, in seconds.
export function timing(leg: NationalLeg, metresLong: number, now: number): { runSec: number; dueSec: number } {
  const expected = leg.arriveAt === null ? metresLong / TYPICAL_METRES_PER_SEC : (leg.arriveAt - leg.leftAt) / 1000;
  const runSec = Math.max(MIN_RUN_SEC, metresLong / TOP_METRES_PER_SEC, expected);
  return { runSec: Math.round(runSec), dueSec: Math.round(runSec - (now - leg.leftAt) / 1000) };
}

export function placeNationalTrain(
  train: NationalTrain,
  stations: Map<string, Station>,
  links: Links,
  now: number,
): PlacedNationalTrain | null {
  // Stations this train has reported from, newest first.
  const called = train.recent
    .map((s, i) => ({ station: stations.get(s), at: train.recentAt?.[i] ?? train.reportedAt }))
    .reverse()
    .flatMap((c) => (c.station ? [{ station: c.station, at: c.at }] : []))
    .filter((c, i, all) => i === 0 || c.station.name !== all[i - 1].station.name);
  if (!called.length) return null;
  const here = called[0].station;
  const before = called[1]?.station;
  const atStation = train.event === "arrived" && stations.has(train.stanox);
  const ahead = stationAhead(train, here, stations, links);
  const still = { leftAt: called[0].at, arriveAt: null };
  // With no station ahead, it is taken to be carrying on away from the one before.
  const leg: NationalLeg | null = ahead
    ? {
        ...still,
        from: here,
        to: ahead.station,
        state: atStation ? "start" : "moving",
        arriveAt: atStation || ahead.mins === null ? null : train.reportedAt + ahead.mins * 60_000,
      }
    : before
      ? { ...still, from: before, to: here, state: "end" }
      : null;
  return {
    key: train.id,
    headcode: train.headcode,
    kind: trainKind(train.headcode),
    toc: train.toc,
    atStation,
    previous: (atStation ? before?.name : here.name) ?? null,
    current: atStation ? here.name : null,
    next: ahead?.station.name ?? null,
    lat: here.lat,
    lon: here.lon,
    leg,
    platform: train.platform,
    variation: train.variation,
    event: train.event,
    ageSec: Math.max(0, Math.round((now - train.reportedAt) / 1000)),
  };
}
