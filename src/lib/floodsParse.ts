// Pure parsing of Environment Agency flood-monitoring responses. No imports, so tests can load it.

export type FloodSeverity = 1 | 2 | 3; // 1 severe flood warning, 2 flood warning, 3 flood alert

export type Flood = {
  id: string; // flood area code
  severity: FloodSeverity;
  severityLabel: string; // the Environment Agency's own wording
  area: string;
  water: string; // river or sea
  message: string;
  raisedAt: string; // as published
  tidal: boolean;
  changedAt: string; // when the severity last changed, as published
  county: string;
  team: string; // the Environment Agency area team
  lat: number;
  lon: number;
};

export type AreaPoints = Record<string, [number, number]>; // area code -> [lat, lon]

// The station's usual water levels, in the same unit as its readings. Null when not published.
type Scale = { typicalLow: number | null; typicalHigh: number | null; recordHigh: number | null };

export type Station = Scale & { measure: string; name: string; river: string; town: string; unit: string; lat: number; lon: number };

export type Reading = { value: number; at: string };

export type RiverLevel = Omit<Station, "measure"> &
  Reading & {
    id: string;
    previous: Reading | null; // the reading before this one, once we have seen two
  };

type Raw = Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function parseAreas(items: Raw[]): AreaPoints {
  const out: AreaPoints = {};
  for (const a of items) {
    if (typeof a.notation === "string" && typeof a.lat === "number" && typeof a.long === "number") {
      out[a.notation] = [a.lat, a.long];
    }
  }
  return out;
}

// Keeps warnings in force (levels 1 to 3; 4 means no longer in force). Most severe, then newest, first.
export function parseFloods(items: Raw[], areas: AreaPoints): Flood[] {
  const out: Flood[] = [];
  for (const f of items) {
    const severity = f.severityLevel;
    if (severity !== 1 && severity !== 2 && severity !== 3) continue;
    const id = text(f.floodAreaID);
    const point = areas[id];
    if (!point) continue;
    const floodArea = (f.floodArea ?? {}) as Raw;
    out.push({
      id,
      severity,
      severityLabel: text(f.severity),
      area: text(f.description),
      water: text(floodArea.riverOrSea),
      message: text(f.message).trim(),
      raisedAt: text(f.timeRaised),
      tidal: f.isTidal === true,
      changedAt: text(f.timeSeverityChanged),
      county: text(floodArea.county),
      team: text(f.eaAreaName),
      lat: point[0],
      lon: point[1],
    });
  }
  return out.sort((a, b) => a.severity - b.severity || b.raisedAt.localeCompare(a.raisedAt));
}

// Stations on a named river with a water level ("Stage") measure.
export function parseStations(items: Raw[]): Station[] {
  const out: Station[] = [];
  for (const s of items) {
    if (typeof s.lat !== "number" || typeof s.long !== "number" || typeof s.riverName !== "string") continue;
    const measures = Array.isArray(s.measures) ? (s.measures as Raw[]) : [];
    const stage = measures.find((m) => m.parameter === "level" && m.qualifier === "Stage");
    if (!stage || typeof stage["@id"] !== "string") continue;
    const scale = (s.stageScale ?? {}) as Raw;
    const record = (scale.maxOnRecord ?? {}) as Raw;
    out.push({
      typicalLow: num(scale.typicalRangeLow),
      typicalHigh: num(scale.typicalRangeHigh),
      recordHigh: num(record.value),
      measure: stage["@id"],
      name: text(s.label),
      river: s.riverName,
      town: text(s.town),
      unit: text(stage.unitName),
      lat: s.lat,
      lon: s.long,
    });
  }
  return out;
}

// Joins the latest readings to stations. Readings older than maxAgeMs are dropped, not shown as current.
export function joinLevels(stations: Station[], readings: Raw[], now: number, maxAgeMs: number): RiverLevel[] {
  const latest = new Map<string, Reading>();
  for (const r of readings) {
    if (typeof r.measure !== "string" || typeof r.value !== "number" || typeof r.dateTime !== "string") continue;
    latest.set(r.measure, { value: r.value, at: r.dateTime });
  }
  const out: RiverLevel[] = [];
  for (const { measure, ...s } of stations) {
    const r = latest.get(measure);
    if (!r || now - Date.parse(r.at) > maxAgeMs) continue;
    out.push({ ...s, id: measure, value: r.value, at: r.at, previous: null });
  }
  return out;
}

// The feed only gives the latest reading, so the one before comes from our own last snapshot.
export function withTrend(before: RiverLevel[], latest: RiverLevel[]): RiverLevel[] {
  const known = new Map(before.map((l) => [l.id, l]));
  return latest.map((l) => {
    const k = known.get(l.id);
    if (!k) return l;
    return { ...l, previous: k.at === l.at ? (k.previous ?? null) : { value: k.value, at: k.at } };
  });
}
