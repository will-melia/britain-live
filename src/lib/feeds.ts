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
