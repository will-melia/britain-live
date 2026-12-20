// Feed config. Rules and attribution: context/data-feeds.md. Never call these from the browser.

export const ADSB = {
  baseUrl: "https://api.adsb.lol",
  // Header name from the adsb.lol OpenAPI spec (checked 2026-12-15).
  keyHeader: "x-api-key",
  // adsb.lol has no bounding box, only circles of up to 250nm, and none holds the whole UK.
  // One circle centred on the Irish Sea side of Cumbria covers most of it. It misses Shetland,
  // Orkney, the far north and north-west of Scotland, Scilly and the tip of Cornwall.
  circles: {
    uk: { lat: 54.0, lon: -3.0, radiusNm: 250 },
  },
  // Anonymous key: 500 requests/day. One circle every 360s would be 240/day, so the
  // cache TTL is the real limiter. Raise the quota and lower this when a bigger key arrives.
  cacheTtlMs: 360_000,
  dailyCallLimit: 450, // stop below 500, leaving room for manual tests
  timeoutMs: 10_000,
} as const;

export const OPEN_METEO = {
  baseUrl: "https://api.open-meteo.com/v1/forecast",
  // One batched call covers all cities. 15 min = 96 calls/day, far under the free limits.
  cacheTtlMs: 15 * 60_000,
  timeoutMs: 10_000,
} as const;

// 20 cities spread across England, Scotland, Wales and Northern Ireland: [name, lat, lon].
export const WEATHER_CITIES: readonly (readonly [string, number, number])[] = [
  ["London", 51.5074, -0.1278],
  ["Birmingham", 52.4862, -1.8904],
  ["Manchester", 53.4808, -2.2426],
  ["Leeds", 53.8008, -1.5491],
  ["Liverpool", 53.4084, -2.9916],
  ["Newcastle", 54.9783, -1.6178],
  ["Sheffield", 53.3811, -1.4701],
  ["Nottingham", 52.9548, -1.1581],
  ["Bristol", 51.4545, -2.5879],
  ["Southampton", 50.9097, -1.4044],
  ["Norwich", 52.6309, 1.2974],
  ["Plymouth", 50.3755, -4.1427],
  ["Cardiff", 51.4816, -3.1791],
  ["Swansea", 51.6214, -3.9436],
  ["Edinburgh", 55.9533, -3.1883],
  ["Glasgow", 55.8642, -4.2518],
  ["Aberdeen", 57.1497, -2.0943],
  ["Inverness", 57.4778, -4.2247],
  ["Belfast", 54.5973, -5.9301],
  ["Carlisle", 54.8925, -2.9329],
];

// Met Office open data on AWS (CC BY-SA 4.0, free, unsupported, no key). Checked 2026-12-15.
// Rules and attribution: context/data-feeds.md. Only the server collector calls these buckets.
export const MET_OFFICE = {
  radarBucket: "https://met-office-radar-obs-data.s3.eu-west-2.amazonaws.com",
  modelBucket: "https://met-office-atmospheric-model-data.s3.eu-west-2.amazonaws.com",
  // The radar HDF5 files carry no projection. The UK composite is a 1 km British National Grid
  // raster, row 0 at the north edge. Origin checked 2026-12-15 against the UKV rainfall field
  // (cross-correlation over six rainy frames, agrees within ~10 km) and against the radar
  // coverage edges (Jersey radar sets the southern edge at about -335 km northing).
  radarGrid: { cols: 1725, rows: 2175, cellM: 1000, westM: -405_000, northM: 1_550_000 },
  radarFramesMin: 15, // a frame every 15 minutes, published within ~20 minutes of validity
  radarCheckMs: 5 * 60_000, // look for a new frame at most this often
  radarMaxLookbackFrames: 8, // 2 hours
  radarStaleMs: 45 * 60_000,
  // UKV 2 km model: a run every hour, published roughly 3 to 6 hours after its start time.
  // Fog and cloud show the model field valid at the current hour, from the freshest run found.
  modelMaxLeadHours: 10,
  modelCheckMs: 15 * 60_000,
  modelRefetchMs: 55 * 60_000, // a newer run may exist for the same hour, so refresh hourly
  modelStaleMs: 3 * 3_600_000, // valid time this far behind now means we could not refresh
  timeoutMs: 30_000,
  attribution:
    "Met Office data © Crown copyright, CC BY-SA 4.0. Reprojected and coloured for this map (changes made).",
  licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
} as const;

// Environment Agency real-time flood-monitoring API (OGL v3.0, no key). Rules: context/data-feeds.md.
export const ENV_AGENCY = {
  baseUrl: "https://environment.data.gov.uk/flood-monitoring",
  cacheTtlMs: 15 * 60_000, // warnings and latest readings
  referenceTtlMs: 24 * 3_600_000, // station and flood area locations rarely change
  maxReadingAgeMs: 24 * 3_600_000,
  timeoutMs: 30_000,
  attribution: "This uses Environment Agency flood and river level data from the real-time data API (Beta).",
} as const;

// TfL Unified API arrival predictions (London only, OGL v2.0 with TfL amendments). Not GPS
// positions. The licence applies from registration, so register a free app key at
// api-portal.tfl.gov.uk and set TFL_APP_KEY in .env.local before any public launch (server-side
// only; tflUrl adds it). Attribution: "Powered by TfL Open Data".
export const TFL = {
  baseUrl: "https://api.tfl.gov.uk",
  modes: ["tube", "overground", "elizabeth-line", "tram"],
  // One call per mode, so at most 4 calls a minute, about 5 MB each time.
  cacheTtlMs: 60_000,
  // Station order and positions per line: about 19 calls, once a day.
  routeTtlMs: 24 * 3_600_000,
  retryAfterFailMs: 2 * 60_000,
  timeoutMs: 20_000,
} as const;

// TfL bus route geometry, for the simulated London buses. Reference data: one background job on the server fetches
// one line at a time (about 545 calls, under an hour), keeps it in .cache/bus-routes.json and refreshes it monthly.
export const TFL_BUS = {
  gapMs: 6_000, // 10 calls a minute; keyless TfL allows about 50
  ttlMs: 30 * 24 * 3_600_000,
  retryAfterFailMs: 3_600_000, // a line that failed is not asked for again this soon
  backoffMs: 5 * 60_000, // after three failures in a row, or a 429 with no Retry-After
  timeoutMs: 30_000,
  saveEvery: 5, // lines fetched between writes to disk
} as const;

// Network Rail Train Movements (TRUST) from the Rail Data Marketplace, OGL v3.0, licensed for
// use in the UK. A live Kafka stream: one connection per server, login in .env.local.
export const NWR_MOVEMENTS = {
  maxAgeMs: 30 * 60_000, // a train not reported for this long is dropped
  warmUpMs: 8_000,
  firstDataWaitMs: 25_000,
  retryAfterFailMs: 2 * 60_000,
  saveEveryMs: 30_000,
  // London Overground and Elizabeth line operator numbers: TfL's layer draws those.
  tflOperators: ["30", "33"],
} as const;

// Open Waters AIS (ships). Free for non-commercial use (no ads, no payments, no paid features):
// a paid plan is needed before any of those. Rules: context/data-feeds.md.
export const OPEN_WATERS = {
  baseUrl: "https://ais.openwaters.io",
  // [minLat, minLon, maxLat, maxLon]. The free personal token (OPEN_WATERS_TOKEN, never expires)
  // allows areas up to 400 square degrees, so the UK is one box. Without a token, areas are capped
  // at 100 square degrees, so the UK is two boxes.
  boxes: [[49.8, -8.7, 60.9, 2]],
  boxesAnonymous: [
    [49.8, -8.7, 55, 2],
    [55, -8.7, 60.9, 2],
  ],
  // One call a minute with the token (two without; the anonymous limit is 20 area queries a minute).
  cacheTtlMs: 60_000,
  retryAfterFailMs: 2 * 60_000,
  maxPositionAgeMs: 30 * 60_000,
  timeoutMs: 40_000,
} as const;

// Real traffic that shapes the simulated cars (rules: context/data-feeds.md). Server-side only, one shared cache.
// TfL road disruptions and corridor status: London, live, OGL v2.0 with TfL amendments, 2 calls a minute at most.
// National Highways WebTRIS: strategic roads, OGL v3.0 (stated on data.gov.uk), no key. Updates have been paused since
// June 2026, so this is a typical week of measured speed and flow, not live. Max 30 sites per call.
export const TRAFFIC_REAL = {
  tflDisruptionTtlMs: 60_000,
  tflRetryAfterFailMs: 2 * 60_000,
  tflTimeoutMs: 20_000,
  webtris: {
    baseUrl: "https://webtris.nationalhighways.co.uk/api/v1.0",
    // Sites are a spread sample (one per grid cell and direction), not the whole network: about 15 report calls.
    cellLat: 0.3,
    cellLon: 0.5,
    maxSites: 450,
    sitesPerCall: 30,
    windowDays: 7,
    // Keep a week of data for this long. The feed is paused, so it rarely has anything newer.
    ttlMs: 7 * 24 * 3_600_000,
    retryAfterFailMs: 30 * 60_000,
    gapBetweenCallsMs: 1_500,
    timeoutMs: 60_000,
  },
  attributionTfl:
    "Powered by TfL Open Data. Contains OS data © Crown copyright and database rights 2016 and Geomni UK Map data © and database rights [2019].",
  attributionNh: "Contains National Highways data © Crown copyright, licensed under the Open Government Licence v3.0.",
} as const;

// Adds the registered app key (if set) to a TfL URL. Server-side only: never ship the key to a browser.
// In production the TfL layer stays off until a key is set: the licence applies from registration.
export function tflUrl(path: string): string {
  const key = process.env.TFL_APP_KEY;
  if (!key && process.env.NODE_ENV === "production") throw new Error("TfL layer off: set TFL_APP_KEY (register first)");
  return `${TFL.baseUrl}${path}${key ? `${path.includes("?") ? "&" : "?"}app_key=${encodeURIComponent(key)}` : ""}`;
}
