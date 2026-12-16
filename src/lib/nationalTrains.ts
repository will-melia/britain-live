import "server-only";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { Kafka, logLevel, type Consumer } from "kafkajs";
import { NWR_MOVEMENTS } from "./feeds";
import stationList from "../data/rail-stations.json";
import { stationsByStanox, type Station } from "./nationalTrainPlaces";
import { applyMovements, dropStale, parseCorpus, type Links, type NationalTrain, type Place } from "./nationalTrainsParse";

export type NationalTrainsResult = {
  trains: NationalTrain[];
  places: Map<string, Place>;
  stations: Map<string, Station>; // the location numbers that are stations, with coordinates
  links: Links;
  error: string | null;
};

type State = {
  trains: Map<string, NationalTrain>;
  consumer?: Consumer;
  starting?: Promise<void>;
  startedAt: number;
  received: number;
  failedAt: number;
  lastError: string | null;
  places?: Map<string, Place>;
  stations?: Map<string, Station>;
  links: Links;
  savedAt: number;
};

const G = globalThis as unknown as { __nationalTrains?: State };

const CACHE = join(process.cwd(), ".cache");
const SNAPSHOT = join(CACHE, "national-trains.json");

// Location names and numbers come from a CORPUS download kept outside git. Without it, numbers
// are shown and no train can be placed on the map.
function loadPlaces(state: State) {
  if (!state.places || !state.stations) {
    try {
      const xml = gunzipSync(readFileSync(join(CACHE, "corpus.xml.gz"))).toString("utf8");
      state.places = parseCorpus(xml);
      state.stations = stationsByStanox(xml, stationList);
    } catch {
      return { places: new Map<string, Place>(), stations: new Map<string, Station>() };
    }
  }
  return { places: state.places, stations: state.stations };
}

// The feed only sends changes, so what has been heard is kept over a restart. Without it a
// train between stations would be lost until it next called at one.
function restore(): Pick<State, "trains" | "links"> {
  try {
    const saved = JSON.parse(readFileSync(SNAPSHOT, "utf8")) as {
      trains: NationalTrain[];
      links: [string, [string, number | null][]][];
    };
    return {
      trains: new Map(saved.trains.map((t) => [t.id, t])),
      links: new Map(saved.links.map(([from, to]) => [from, new Map(to)])),
    };
  } catch {
    return { trains: new Map(), links: new Map() };
  }
}

function save(state: State) {
  if (Date.now() - state.savedAt < NWR_MOVEMENTS.saveEveryMs) return;
  state.savedAt = Date.now();
  try {
    mkdirSync(CACHE, { recursive: true });
    const links = [...state.links].map(([from, to]) => [from, [...to]]);
    writeFileSync(`${SNAPSHOT}.tmp`, JSON.stringify({ trains: [...state.trains.values()], links }));
    renameSync(`${SNAPSHOT}.tmp`, SNAPSHOT);
  } catch (e) {
    console.warn(`[national rail] could not save: ${e instanceof Error ? e.message : e}`);
  }
}

async function start(state: State) {
  const { NWR_TM_BOOTSTRAP, NWR_TM_TOPIC, NWR_TM_GROUP, NWR_TM_USERNAME, NWR_TM_PASSWORD } = process.env;
  if (!NWR_TM_BOOTSTRAP || !NWR_TM_TOPIC || !NWR_TM_GROUP || !NWR_TM_USERNAME || !NWR_TM_PASSWORD) {
    throw new Error("National Rail feed not set up on this server (NWR_TM_* in .env.local)");
  }
  const kafka = new Kafka({
    clientId: "britain-live",
    brokers: [NWR_TM_BOOTSTRAP],
    ssl: true,
    sasl: { mechanism: "plain", username: NWR_TM_USERNAME, password: NWR_TM_PASSWORD },
    logLevel: logLevel.ERROR,
  });
  const consumer = kafka.consumer({ groupId: NWR_TM_GROUP });
  consumer.on(consumer.events.CRASH, ({ payload }) => {
    state.lastError = payload.error.message;
    if (payload.restart) return; // kafkajs reconnects by itself
    state.consumer = undefined;
    state.failedAt = Date.now();
  });
  try {
    await consumer.connect();
    await consumer.subscribe({ topic: NWR_TM_TOPIC, fromBeginning: false });
    await consumer.run({
      eachMessage: async ({ message }) => {
        if (!message.value) return;
        applyMovements(state.trains, message.value.toString(), state.links);
        state.received++;
        state.lastError = null;
        if (state.received % 500 === 0) dropStale(state.trains, Date.now(), NWR_MOVEMENTS.maxAgeMs);
        save(state);
      },
    });
  } catch (e) {
    await consumer.disconnect().catch(() => {});
    throw e;
  }
  state.consumer = consumer;
  state.startedAt = Date.now();
}

// Every visitor reads this. One connection per server listens to the feed; a page load never
// calls Network Rail. Only one running server may use the login: two would split the feed.
export async function getNationalTrains(): Promise<NationalTrainsResult> {
  const state: State = (G.__nationalTrains ??= {
    ...restore(), startedAt: 0, received: 0, failedAt: 0, lastError: null, savedAt: 0,
  });
  if (!state.consumer && Date.now() - state.failedAt >= NWR_MOVEMENTS.retryAfterFailMs) {
    state.starting ??= start(state)
      .catch((e) => {
        state.lastError = e instanceof Error ? e.message : String(e);
        state.failedAt = Date.now();
      })
      .finally(() => {
        state.starting = undefined;
      });
    await state.starting;
  }
  // Just after connecting there is little to show, so give the feed a moment.
  while (
    state.consumer &&
    (state.received === 0 || Date.now() - state.startedAt < NWR_MOVEMENTS.warmUpMs) &&
    Date.now() - state.startedAt < NWR_MOVEMENTS.firstDataWaitMs
  ) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  dropStale(state.trains, Date.now(), NWR_MOVEMENTS.maxAgeMs);
  return { trains: [...state.trains.values()], ...loadPlaces(state), links: state.links, error: state.lastError };
}
