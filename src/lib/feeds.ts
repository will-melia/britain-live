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
