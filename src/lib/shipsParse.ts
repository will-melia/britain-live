// Pure parsing of Open Waters AIS vessel responses. No imports, so tests can load it.

export type ShipKind = "cargo" | "tanker" | "passenger" | "fishing" | "leisure" | "other";

// Which 3D boat to draw. Finer than the kind: rescue and military ships get their own.
export type ShipModel = Exclude<ShipKind, "other"> | "tug" | "lifeboat" | "military";

export type Ship = {
  mmsi: number;
  name: string;
  kind: ShipKind;
  model: ShipModel;
  lat: number;
  lon: number;
  knots: number | null;
  course: number | null; // direction of travel, degrees from north
  destination: string;
  seenAt: string;
  // Typed into the ship's transponder by its crew. Empty or null when not sent.
  flag: string; // two-letter country code
  callsign: string;
  imo: number | null;
  lengthM: number | null;
  widthM: number | null;
  draughtM: number | null;
  status: string;
  eta: string; // "5 Dec, 07:00", UTC
  source: string; // who received the latest position
};

// Only sources whose terms have been read. AISStream is not allowed (CLAUDE.md), and any new
// source stays out until someone has checked it.
const ALLOWED_SOURCE = /^(aishub|barentswatch|kystverket|digitraffic|udp|mmsi|station(:.*)?)$/;

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

// AIS ship type codes (ITU-R M.1371).
export function shipKind(type: unknown): ShipKind {
  const t = num(type);
  if (t === null) return "other";
  if (t >= 70 && t <= 79) return "cargo";
  if (t >= 80 && t <= 89) return "tanker";
  if ((t >= 60 && t <= 69) || (t >= 40 && t <= 49)) return "passenger"; // 40s: high speed craft
  if (t === 30) return "fishing";
  if (t === 36 || t === 37) return "leisure"; // sailing, pleasure craft
  return "other";
}

export function shipModel(type: unknown): ShipModel {
  if (num(type) === 51) return "lifeboat"; // search and rescue
  if (num(type) === 35) return "military";
  const kind = shipKind(type);
  // Tugs are the largest named group among the rest, so they stand in for all of them.
  return kind === "other" ? "tug" : kind;
}

// AIS navigational status codes. 9, 10, 13, 14 and 15 are reserved or "not defined".
const STATUS: Record<number, string> = {
  0: "Under way", 1: "At anchor", 2: "Not under command", 3: "Restricted manoeuvring", 4: "Limited by draught",
  5: "Moored", 6: "Aground", 7: "Fishing", 8: "Under sail", 11: "Towing", 12: "Pushing or towing",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const positive = (v: unknown) => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};

// AIS sends the arrival time as "MM-DD HH:MM" with no year; 00-00 24:60 means not set.
export function formatEta(v: unknown): string {
  const m = /^(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(text(v));
  if (!m) return "";
  const [, month, day, hour, minute] = m;
  if (!MONTHS[Number(month) - 1] || Number(day) < 1 || Number(day) > 31) return "";
  const date = `${Number(day)} ${MONTHS[Number(month) - 1]}`;
  return Number(hour) < 24 && Number(minute) < 60 ? `${date}, ${hour}:${minute}` : date;
}

function sourceName(source: string) {
  if (source === "aishub") return "AISHub";
  if (source === "barentswatch") return "BarentsWatch";
  if (source === "kystverket") return "Kystverket";
  if (source === "digitraffic") return "Digitraffic";
  return "a volunteer receiver";
}

// The longest ship built was 458 m. Above that the transponder is set up wrong, often with every
// dimension field at its maximum (which reads as 512 x 64 m), so neither number can be trusted.
const MAX_LENGTH_M = 460;

export function toShips(features: unknown[], now: number, maxAgeMs: number): Ship[] {
  const byMmsi = new Map<number, Ship>();
  for (const feature of features) {
    const f = feature as { geometry?: { coordinates?: unknown[] }; properties?: Record<string, unknown> } | null;
    const p = f?.properties;
    if (!p || p.kind !== "vessel" || !ALLOWED_SOURCE.test(text(p.source))) continue;
    const mmsi = num(p.mmsi);
    const lon = num(f.geometry?.coordinates?.[0]);
    const lat = num(f.geometry?.coordinates?.[1]);
    const seen = Date.parse(text(p.seen));
    if (mmsi === null || lat === null || lon === null || Number.isNaN(seen) || now - seen > maxAgeMs) continue;
    const known = byMmsi.get(mmsi);
    if (known && Date.parse(known.seenAt) >= seen) continue;
    // AIS uses 511 (heading) and 360 (course over ground) for "not available".
    const heading = num(p.heading);
    const cog = num(p.cog);
    const sog = num(p.sog);
    const length = positive(p.length);
    const badSize = length !== null && length > MAX_LENGTH_M;
    byMmsi.set(mmsi, {
      mmsi,
      name: text(p.name),
      kind: shipKind(p.type),
      model: shipModel(p.type),
      lat,
      lon,
      knots: sog !== null && sog < 102.3 ? sog : null, // 102.3 means not available
      // Course over ground is where the ship is going. Heading is where the bow points, which
      // differs in a tide or crosswind, so it is only the fallback.
      course: cog !== null && cog < 360 ? cog : heading !== null && heading < 360 ? heading : null,
      destination: text(p.destination),
      seenAt: new Date(seen).toISOString(),
      flag: /^[A-Z]{2}$/.test(text(p.flag)) ? text(p.flag) : "",
      callsign: text(p.callsign),
      imo: positive(p.imo),
      lengthM: badSize ? null : length,
      widthM: badSize ? null : positive(p.beam),
      draughtM: positive(p.draught),
      status: STATUS[num(p.nav_status) ?? -1] ?? "",
      eta: formatEta(p.eta),
      source: sourceName(text(p.source)),
    });
  }
  return [...byMmsi.values()];
}

// A ship drops out of a response when its latest report came from a source we do not use, so
// keep its last allowed position until that is too old.
export function mergeShips(previous: Ship[], latest: Ship[], now: number, maxAgeMs: number): Ship[] {
  const byMmsi = new Map<number, Ship>();
  for (const s of [...previous, ...latest]) {
    const known = byMmsi.get(s.mmsi);
    if (now - Date.parse(s.seenAt) <= maxAgeMs && (!known || s.seenAt >= known.seenAt)) byMmsi.set(s.mmsi, s);
  }
  return [...byMmsi.values()];
}
