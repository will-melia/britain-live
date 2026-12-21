// Real traffic facts that shape the simulated cars. Pure parsing: no network, no clock unless passed in.
// Two open sources (rules: context/data-feeds.md):
//  - TfL Unified API road disruptions and corridor status (London, live, about a minute old).
//  - National Highways WebTRIS counts (strategic roads, not live: a typical week of measured speed and flow).

export type LonLat = [number, number];

// 0 none, 1 minimal, 2 moderate, 3 serious, 4 severe.
export type Severity = 0 | 1 | 2 | 3 | 4;

export type Incident = {
  id: string;
  lon: number;
  lat: number;
  severity: Severity;
  closed: boolean; // the road (or a carriageway) is shut
  kind: "works" | "collision" | "event" | "other";
  corridors: string[]; // TfL corridor ids, e.g. "a20"
  rings?: LonLat[][]; // the affected stretch as a polygon, when TfL sends one (outer rings only)
  text: string; // a short description for a tooltip
};

export type Corridor = { id: string; name: string; severity: Severity };

export type Site = { id: string; name: string; lon: number; lat: number; bearing: number | null };

// Typical week at one measuring site: 48 slots, hour of the day 0..23 for a weekday, then 24..47 for a weekend
// day. Speed in mph, flow in vehicles per hour for that carriageway. null where nothing was measured.
export type SiteProfile = {
  id: string;
  lon: number;
  lat: number;
  bearing: number | null; // direction of travel, degrees clockwise from north; null when the site does not say
  mph: (number | null)[];
  flow: (number | null)[];
};

const SEVERITY: Record<string, Severity> = { "no impact": 0, minimal: 1, minor: 1, moderate: 2, serious: 3, severe: 4, closure: 4 };

export function severityOf(word: unknown): Severity {
  return typeof word === "string" ? (SEVERITY[word.trim().toLowerCase()] ?? 0) : 0;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// "The road is closed due to a collision" and "Road is closed due to Thames Water works" close it; "one lane
// closed" and "closed to buses" do not.
const CLOSED = /\b(?:road|street|carriageway|bridge|tunnel|junction|both directions|all lanes)\b[^.]{0,40}?\b(?:is|are|has been|have been|remains|will be)\s+(?:fully\s+)?closed\b/i;

export function isClosure(hasClosures: boolean, text: string): boolean {
  return hasClosures || CLOSED.test(text);
}

function kindOf(category: unknown): Incident["kind"] {
  const c = typeof category === "string" ? category.toLowerCase() : "";
  if (c.includes("work")) return "works";
  if (c.includes("collision") || c.includes("accident") || c.includes("incident")) return "collision";
  if (c.includes("event")) return "event";
  return "other";
}

// Keeps at most `max` points of a ring, evenly spaced, so the polygons sent to the browser stay small.
export function thin(ring: LonLat[], max: number): LonLat[] {
  if (ring.length <= max) return ring;
  const out: LonLat[] = [];
  for (let i = 0; i < max; i++) out.push(ring[Math.round((i * (ring.length - 1)) / (max - 1))]);
  return out;
}

function ringsOf(geometry: unknown): LonLat[][] | undefined {
  if (!isObj(geometry)) return undefined;
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : null;
  if (!Array.isArray(polys)) return undefined;
  const rings: LonLat[][] = [];
  for (const poly of polys) {
    const outer = Array.isArray(poly) ? poly[0] : null;
    if (!Array.isArray(outer)) continue;
    const pts: LonLat[] = [];
    for (const p of outer) {
      if (Array.isArray(p) && num(p[0]) !== null && num(p[1]) !== null) pts.push([Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]);
    }
    if (pts.length >= 4) rings.push(thin(pts, 48));
  }
  return rings.length ? rings : undefined;
}

// TfL /Road/all/Disruption: the disruptions in force at `now`. Planned ones that have not started and ones that have
// ended are dropped. Collisions count for at least a moderate slowdown even when TfL rates them minimal.
export function parseDisruptions(raw: unknown, now: number): Incident[] {
  if (!Array.isArray(raw)) return [];
  const out: Incident[] = [];
  for (const d of raw) {
    if (!isObj(d)) continue;
    const status = typeof d.status === "string" ? d.status.toLowerCase() : "";
    if (status && !status.startsWith("active")) continue;
    const start = typeof d.startDateTime === "string" ? Date.parse(d.startDateTime) : NaN;
    const end = typeof d.endDateTime === "string" ? Date.parse(d.endDateTime) : NaN;
    if (Number.isFinite(start) && start > now) continue;
    if (Number.isFinite(end) && end < now) continue;
    const g = isObj(d.geography) ? d.geography : null;
    const c = g && Array.isArray(g.coordinates) ? g.coordinates : null;
    const lon = c ? num(c[0]) : null;
    const lat = c ? num(c[1]) : null;
    if (lon === null || lat === null) continue;
    const text = typeof d.comments === "string" ? d.comments.replace(/\s+/g, " ").trim() : "";
    const kind = kindOf(d.category);
    let severity = severityOf(d.severity);
    const closed = isClosure(d.hasClosures === true, text);
    if (kind === "collision" && severity < 2) severity = 2;
    if (closed && severity < 2) severity = 2;
    out.push({
      id: String(d.id ?? `${lon},${lat}`),
      lon,
      lat,
      severity,
      closed,
      kind,
      corridors: Array.isArray(d.corridorIds) ? d.corridorIds.filter((x): x is string => typeof x === "string") : [],
      rings: ringsOf(d.geometry),
      text: text.slice(0, 200),
    });
  }
  return out;
}

// TfL /Road: the status of each corridor ("Good", "Minor", "Moderate", "Serious", "Severe", "Closure").
export function parseCorridors(raw: unknown): Corridor[] {
  if (!Array.isArray(raw)) return [];
  const out: Corridor[] = [];
  for (const r of raw) {
    if (!isObj(r) || typeof r.id !== "string") continue;
    const severity = severityOf(r.statusSeverity);
    if (severity > 0) out.push({ id: r.id, name: typeof r.displayName === "string" ? r.displayName : r.id, severity });
  }
  return out;
}

const BEARINGS: Record<string, number> = { northbound: 0, eastbound: 90, southbound: 180, westbound: 270 };

// WebTRIS /sites: active measuring sites. The description ends with the direction ("...; Westbound").
export function parseSites(raw: unknown): Site[] {
  const rows = isObj(raw) && Array.isArray(raw.sites) ? raw.sites : [];
  const out: Site[] = [];
  for (const s of rows) {
    if (!isObj(s) || s.Status !== "Active") continue;
    const lon = num(s.Longitude);
    const lat = num(s.Latitude);
    if (lon === null || lat === null || typeof s.Name !== "string") continue;
    const last = typeof s.Description === "string" ? (s.Description.split(";").pop() ?? "").trim().toLowerCase() : "";
    out.push({ id: String(s.Id), name: s.Name, lon, lat, bearing: BEARINGS[last] ?? null });
  }
  return out;
}

// One site from each cell of a grid, so the sample spreads over the country instead of bunching on the
// busiest motorways. Sites are taken in the order given (stable), and a name used twice is skipped (a report
// row names its site, so two sites sharing a name could not be told apart).
export function pickSites(sites: Site[], cellLat: number, cellLon: number, max: number): Site[] {
  const counts = new Map<string, number>();
  for (const s of sites) counts.set(s.name, (counts.get(s.name) ?? 0) + 1);
  const seen = new Set<string>();
  const out: Site[] = [];
  for (const s of sites) {
    if (counts.get(s.name) !== 1) continue;
    const key = `${Math.floor(s.lat / cellLat)}/${Math.floor(s.lon / cellLon)}/${s.bearing ?? "x"}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

const SLOTS = 48;

type Acc = { vol: number; speedVol: number; slots: number };

// WebTRIS /reports/Daily rows (15 minute intervals) into one typical-week profile per site name. Speed is
// averaged weighted by volume. Sites with fewer than 8 hours measured are dropped.
export function buildProfiles(rows: unknown[], sites: Map<string, Site>): SiteProfile[] {
  const acc = new Map<string, Acc[]>();
  for (const r of rows) {
    if (!isObj(r)) continue;
    const name = r["Site Name"];
    const site = typeof name === "string" ? sites.get(name) : undefined;
    const date = typeof r["Report Date"] === "string" ? Date.parse(`${r["Report Date"].slice(0, 10)}T00:00:00Z`) : NaN;
    const interval = Number(r["Time Interval"]);
    const mph = parseInt(String(r["Avg mph"]), 10);
    const vol = parseInt(String(r["Total Volume"]), 10);
    if (!site || !Number.isFinite(date) || !Number.isInteger(interval) || interval < 0 || interval > 95) continue;
    if (!Number.isFinite(mph) || !Number.isFinite(vol) || mph <= 0 || vol < 0) continue;
    const day = new Date(date).getUTCDay();
    const slot = (day === 0 || day === 6 ? 24 : 0) + Math.floor(interval / 4);
    let list = acc.get(site.name);
    if (!list) acc.set(site.name, (list = Array.from({ length: SLOTS }, () => ({ vol: 0, speedVol: 0, slots: 0 }))));
    list[slot].vol += vol;
    list[slot].speedVol += mph * vol;
    list[slot].slots++;
  }
  const out: SiteProfile[] = [];
  for (const [name, list] of acc) {
    const site = sites.get(name)!;
    const mph = list.map((a) => (a.slots && a.vol > 0 ? Math.round((a.speedVol / a.vol) * 10) / 10 : null));
    const flow = list.map((a) => (a.slots ? Math.round((a.vol / a.slots) * 4) : null));
    if (mph.filter((v) => v !== null).length < 8) continue;
    out.push({ id: site.id, lon: Math.round(site.lon * 1e5) / 1e5, lat: Math.round(site.lat * 1e5) / 1e5, bearing: site.bearing, mph, flow });
  }
  return out;
}

// The slot of a profile for a moment in UK local time.
export function slotAt(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "numeric", hour12: false, weekday: "short" }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const day = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  return (day === "Sat" || day === "Sun" ? 24 : 0) + hour;
}
