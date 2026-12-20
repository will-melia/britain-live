// UK speed limits for the simulated traffic. Pure code: no map, no browser.
//
// The OpenFreeMap / OpenMapTiles road lines carry no maxspeed (checked against the tile schema and real tiles,
// December 2026: transportation has class, subclass, brunnel, oneway, ramp, expressway, access, surface ... and
// nothing like a limit), so the limits here are the UK's legal ones, chosen from what the tiles do carry:
//
//   motorway                                       70 mph
//   dual carriageway (trunk/primary with the other way's carriageway, or flagged expressway)
//                                                  70 mph, 40 mph in a built-up area
//   single carriageway                             60 mph national limit, 30 mph in a built-up area
//   built-up area                                  30 mph; 20 mph on Welsh restricted roads (minor roads;
//                                                  the A roads there mostly kept 30) and in central London
//                                                  (minor roads, plus every road in the City)
//
// "Built-up" comes from the tiles too (see builtUp.ts: landuse polygons and building density), and Greater
// London counts as built-up whatever the tiles say. If a tile ever does carry maxspeed it wins (parseMaxspeed).
//
// The legal limit is not what traffic does everywhere: nobody does 60 mph down a narrow lane. Each road has a
// practical ceiling under the limit (PRACTICAL_MPH), and Road.speed is the lower of the two. A driver then goes
// at that speed times their own factor (mostly a little under 1, at most about 1.08), and each vehicle kind
// keeps its own cap on top (lorries are limited to 56 mph, buses go slower).

export const MPH = 0.44704;

const rad = Math.PI / 180;
// Metres between two points, flat-earth, good to well under 1% over the tens of kilometres used here.
function distM(lon: number, lat: number, lon2: number, lat2: number) {
  const dx = (lon - lon2) * Math.cos(((lat + lat2) / 2) * rad) * 111320;
  const dy = (lat - lat2) * 110574;
  return Math.hypot(dx, dy);
}

// An outline of Wales, drawn roughly along the English border and out to sea: [lon, lat], good to a few
// hundred metres at the border, which is as exact as the 20 mph rule needs to be.
const WALES: [number, number][] = [
  [-3.15, 53.45], [-2.93, 53.2], [-2.9, 53.0], [-3.06, 52.86], [-3.02, 52.7], [-3.05, 52.55], [-2.99, 52.35],
  [-3.08, 52.17], [-2.99, 51.96], [-2.78, 51.85], [-2.65, 51.72], [-2.64, 51.6], [-2.88, 51.42], [-5.6, 51.1],
  [-5.6, 53.6],
];

export function inWales(lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = WALES.length - 1; i < WALES.length; j = i++) {
    const [xi, yi] = WALES[i];
    const [xj, yj] = WALES[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// How London the point is: 0 elsewhere, 1 Greater London (counted as built-up), 2 central London (20 mph on
// minor roads), 3 the City (20 mph on everything but motorways).
export function londonLevel(lon: number, lat: number): 0 | 1 | 2 | 3 {
  if (distM(lon, lat, -0.0886, 51.5136) < 1600) return 3;
  if (distM(lon, lat, -0.1278, 51.5074) < 4500) return 2;
  if (distM(lon, lat, -0.1, 51.5) < 15000) return 1;
  return 0;
}

// A limit from a tile's maxspeed property, in mph, or null. OSM's default unit is km/h; "30 mph" says so.
export function parseMaxspeed(v: unknown): number | null {
  if (typeof v === "number") return v > 0 && v <= 130 ? Math.round(v / 1.609344 / 5) * 5 : null;
  if (typeof v !== "string") return null;
  const m = /^\s*(\d{1,3})\s*(mph|km\/h)?\s*$/i.exec(v);
  if (!m) return null;
  const n = Number(m[1]);
  const mph = m[2]?.toLowerCase() === "mph" ? n : n / 1.609344;
  return mph > 0 && mph <= 80 ? Math.round(mph / 5) * 5 : null;
}

export type LimitFacts = {
  cls: string;
  ramp: boolean;
  oneway: boolean;
  expressway?: boolean;
  builtUp: boolean;
  lon: number;
  lat: number;
  maxspeed?: unknown; // the tile's own, if it ever has one
};
export type RoadLimit = {
  limitMph: number; // the legal limit
  speed: number; // m/s: what traffic does on this road when free: the lower of the limit and the practical ceiling
  dual: boolean; // one carriageway of a dual carriageway
  builtUp: boolean;
};

// Faster than this is not done on such a road, whatever the limit says (narrow, bendy, parked on).
const PRACTICAL_MPH: Record<string, [rural: number, urban: number]> = {
  motorway: [70, 70],
  trunk: [70, 40],
  primary: [70, 35],
  secondary: [55, 30],
  tertiary: [50, 28],
  minor: [40, 25],
  service: [15, 12],
};
const RAMP_MPH = 40;

export const isDual = (f: Pick<LimitFacts, "cls" | "ramp" | "oneway" | "expressway">) =>
  !f.ramp && (f.cls === "trunk" || f.cls === "primary") && (f.oneway || !!f.expressway);

export function legalLimitMph(f: LimitFacts): number {
  const given = parseMaxspeed(f.maxspeed);
  if (given !== null) return given;
  if (f.cls === "motorway") return f.ramp ? 50 : 70;
  const london = londonLevel(f.lon, f.lat);
  const built = f.builtUp || london > 0;
  const dual = isDual(f);
  let limit: number;
  if (!built) limit = dual ? 70 : 60;
  else if (dual) limit = london >= 2 ? 30 : 40; // town dual carriageways are mostly 40; in central London 30
  else limit = 30;
  if (built) {
    const small = f.cls === "minor" || f.cls === "service" || f.cls === "tertiary";
    if (london === 3) limit = 20;
    else if (london === 2 && small) limit = 20;
    else if (f.builtUp && inWales(f.lon, f.lat) && small) limit = 20;
  }
  if (f.ramp) limit = Math.min(limit, RAMP_MPH);
  return limit;
}

export function roadLimit(f: LimitFacts): RoadLimit {
  const limitMph = legalLimitMph(f);
  const built = f.builtUp || londonLevel(f.lon, f.lat) > 0;
  const [rural, urban] = PRACTICAL_MPH[f.cls] ?? PRACTICAL_MPH.minor;
  let ceiling = built ? urban : rural;
  if (f.ramp) ceiling = Math.min(ceiling, RAMP_MPH);
  return { limitMph, speed: Math.min(limitMph, ceiling) * MPH, dual: isDual(f), builtUp: built };
}

// The fastest each kind of vehicle goes (mph), whatever the road's speed, or null for no cap of its own.
// Lorries are speed-limited to 56 mph and keep to 50 on single carriageways; buses are slower still.
type Capped = { limitMph: number; dual: boolean; cls: string };
export function vehicleCapMph(kind: string, r: Capped): number | null {
  const fast = r.cls === "motorway" || r.dual;
  if (kind === "lorry") return fast ? 56 : 50;
  if (kind === "bus") return fast ? 50 : 40;
  if (kind === "van") return r.cls === "motorway" ? 70 : fast ? 65 : null;
  return null;
}

// What a vehicle of this kind wants to do on this road before its driver's own factor: the road's speed,
// held down by the kind's own cap.
export function desiredSpeedMs(kind: string, r: Capped & { speed: number }): number {
  const cap = vehicleCapMph(kind, r);
  return cap === null ? r.speed : Math.min(r.speed, cap * MPH);
}
