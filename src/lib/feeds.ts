// Feed config. Rules and attribution: context/data-feeds.md. Never call these from the browser.

export const ADSB = {
  baseUrl: "https://api.adsb.lol",
  // Header name from the adsb.lol OpenAPI spec (checked 2026-12-15).
  keyHeader: "x-api-key",
  // adsb.lol has no bounding box, only circles of up to 250nm. Two circles cover the UK;
  // for now we poll the south one only (Scilly to the Humber). North is centre 57.6, -4.0.
  circles: {
    south: { lat: 52.6, lon: -2.8, radiusNm: 250 },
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
