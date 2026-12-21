// Shapes the simulated roads with real traffic facts (see trafficRealParse.ts). Pure code: no map, no network.
//
// The simulation reads `road.speed` and `road.density` as it runs. This changes them in place, always from the values
// the road was built with (kept aside here), so applying again never compounds and a road with no data around it
// behaves exactly as it did before. Two layers, in this order:
//  1. Measured speed and flow (National Highways sites, a typical week): motorway, trunk and primary roads near a site
//     move toward what was measured at this hour of the week. Where a flow was measured it sets the road's density
//     outright (and marks the road `timed`), since it already says how busy this hour is.
//  2. Live disruptions and corridor status (TfL): roads inside the affected stretch slow down, or are shut.

import { DEMAND_FLOOR } from "./trafficDemand.ts";
import { mercX, mercY, type Network, type Road } from "./trafficNetwork.ts";
import { slotAt, type Corridor, type Incident, type SiteProfile } from "./trafficRealParse.ts";

export type RealData = { incidents: Incident[]; corridors: Corridor[]; sites: SiteProfile[] };

const MPH = 0.44704;
// Roads a counting site can speak for.
const STRATEGIC = new Set(["motorway", "trunk", "primary"]);
const RANK: Record<string, number> = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, minor: 1, service: 0 };

// A site speaks for the road it sits on, this far either side, when that road is on the same class and way.
const SITE_ON_ROAD_M = 60;
const SITE_REACH_M = 1000;
// How far toward the measured value a road moves, at the site and at the edge of its reach.
const PULL_NEAR = 0.85;
const PULL_FAR = 0.5;
// Measured speeds never push a road past these multiples of what it was built with.
const SPEED_CLAMP: [number, number] = [0.2, 1.3];
// A measured density replaces the built (busiest hour) one, kept within these multiples of it: the floor is the
// same "a few are always about" share as the time-of-day profile has.
const DENSITY_CLAMP: [number, number] = [DEMAND_FLOOR, 2.5];

// By TfL severity (none, minimal, moderate, serious, severe): the share of normal speed and of normal traffic left.
const SPEED_LEFT = [1, 0.85, 0.55, 0.35, 0.2];
const DENSITY_LEFT = [1, 0.95, 0.8, 0.6, 0.4];
// How far along the road a disruption of each severity is felt when TfL gives only a point.
const POINT_REACH_M = [0, 40, 70, 110, 160];
// A corridor rated moderate or worse slows the road this far either side of each disruption on it.
const CORRIDOR_REACH_M = 500;
// A closed road: cars already on it crawl off, and no more are placed on it.
const CLOSED_SPEED_LEFT = 0.08;

// The disruptions are what is happening now, so they shape the roads only while the clock shown is within this of
// the real time (not in a Day / Night preview hours away). Measured speeds are a typical week, so they follow the
// clock shown whatever it says.
export const LIVE_WINDOW_MS = 30 * 60_000;
const isLive = (shown: Date, realNow: Date) => Math.abs(shown.getTime() - realNow.getTime()) <= LIVE_WINDOW_MS;

type Base = { speed: number; density: number };
type Effect = { speed: number; density: number };

export type ApplyStats = { sites: number; siteRoads: number; incidentRoads: number; closedRoads: number };

// Distance in metres from a point to the nearest part of a road, and the way the road runs there (unit vector in
// Mercator, in the direction of travel; null for a two-way road).
function nearest(road: Road, px: number, py: number): { d: number; fx: number; fy: number } {
  let best = Infinity;
  let bx = 0;
  let by = 0;
  for (let i = 0; i + 1 < road.xs.length; i++) {
    const dx = road.xs[i + 1] - road.xs[i];
    const dy = road.ys[i + 1] - road.ys[i];
    const l2 = dx * dx + dy * dy;
    const u = l2 ? Math.min(1, Math.max(0, ((px - road.xs[i]) * dx + (py - road.ys[i]) * dy) / l2)) : 0;
    const d = Math.hypot(road.xs[i] + dx * u - px, road.ys[i] + dy * u - py);
    if (d < best) {
      best = d;
      const len = Math.sqrt(l2) || 1;
      bx = dx / len;
      by = dy / len;
    }
  }
  const sign = road.oneway;
  return { d: best / road.perM, fx: sign ? bx * sign : 0, fy: sign ? by * sign : 0 };
}

const near = (road: Road, px: number, py: number, reachM: number) => {
  const r = reachM * road.perM;
  const [x0, y0, x1, y1] = road.box;
  return px >= x0 - r && px <= x1 + r && py >= y0 - r && py <= y1 + r;
};

function inRing(ring: [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export class RealTrafficOverlay {
  private incidents: (Incident & { x: number; y: number; mrings?: [number, number][][] })[] = [];
  private severityOfCorridor = new Map<string, number>();
  private sites: (SiteProfile & { x: number; y: number })[] = [];
  private base = new WeakMap<Road, Base>();
  private appliedSlot = -1;
  private appliedAt = 0;
  private appliedLive = true;

  setIncidents(incidents: Incident[], corridors: Corridor[]) {
    this.incidents = incidents.map((i) => ({
      ...i,
      x: mercX(i.lon),
      y: mercY(i.lat),
      mrings: i.rings?.map((ring) => ring.map(([lon, lat]): [number, number] => [mercX(lon), mercY(lat)])),
    }));
    this.severityOfCorridor = new Map(corridors.map((c) => [c.id.toLowerCase(), c.severity]));
  }

  setSites(sites: SiteProfile[]) {
    this.sites = sites.map((s) => ({ ...s, x: mercX(s.lon), y: mercY(s.lat) }));
  }

  hasData() {
    return this.incidents.length > 0 || this.sites.length > 0;
  }

  // The measured values change with the hour of the week, so re-apply when the hour of the clock shown turns, when
  // it moves to or from a preview, and now and then.
  due(now: Date, realNow = now): boolean {
    return slotAt(now) !== this.appliedSlot || isLive(now, realNow) !== this.appliedLive || Math.abs(now.getTime() - this.appliedAt) > 5 * 60_000;
  }

  private baseOf(road: Road): Base {
    let b = this.base.get(road);
    if (!b) this.base.set(road, (b = { speed: road.speed, density: road.density }));
    return b;
  }

  // now is the time the map shows; realNow the actual time (they differ in a Day / Night preview).
  apply(net: Network, now = new Date(), realNow = now): ApplyStats {
    const stats: ApplyStats = { sites: 0, siteRoads: 0, incidentRoads: 0, closedRoads: 0 };
    this.appliedSlot = slotAt(now);
    this.appliedAt = now.getTime();
    this.appliedLive = isLive(now, realNow);
    for (const r of net.roads) {
      const b = this.baseOf(r);
      r.speed = b.speed;
      r.density = b.density;
      r.timed = false;
    }
    if (!net.roads.length || !this.hasData()) return stats;

    // Where the network is, so far-off sites and disruptions are skipped quickly.
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let perM = 0;
    for (const r of net.roads) {
      x0 = Math.min(x0, r.box[0]);
      y0 = Math.min(y0, r.box[1]);
      x1 = Math.max(x1, r.box[2]);
      y1 = Math.max(y1, r.box[3]);
      perM = r.perM;
    }
    const margin = 2000 * perM;
    const inside = (x: number, y: number) => x >= x0 - margin && x <= x1 + margin && y >= y0 - margin && y <= y1 + margin;

    this.applyMeasured(net, inside, stats);
    if (this.appliedLive) this.applyIncidents(net, inside, stats);
    return stats;
  }

  private applyMeasured(net: Network, inside: (x: number, y: number) => boolean, stats: ApplyStats) {
    const slot = this.appliedSlot;
    const strategic = net.roads.filter((r) => STRATEGIC.has(r.cls));
    if (!strategic.length) return;
    // The nearest site wins a road.
    const claimed = new Map<Road, { site: SiteProfile; d: number }>();
    for (const site of this.sites) {
      if (!inside(site.x, site.y) || site.mph[slot] == null) continue;
      const hx = site.bearing == null ? 0 : Math.sin((site.bearing * Math.PI) / 180);
      const hy = site.bearing == null ? 0 : -Math.cos((site.bearing * Math.PI) / 180);
      const goesMyWay = (n: { fx: number; fy: number }) => site.bearing == null || (n.fx === 0 && n.fy === 0) || n.fx * hx + n.fy * hy > 0.3;
      const found: { road: Road; d: number }[] = [];
      let anchor: Road | null = null;
      let anchorD = SITE_ON_ROAD_M;
      for (const r of strategic) {
        if (!near(r, site.x, site.y, SITE_REACH_M)) continue;
        const n = nearest(r, site.x, site.y);
        if (n.d > SITE_REACH_M || !goesMyWay(n)) continue;
        found.push({ road: r, d: n.d });
        if (n.d < anchorD) {
          anchorD = n.d;
          anchor = r;
        }
      }
      if (!anchor) continue; // the site is not on any road drawn here
      stats.sites++;
      for (const { road, d } of found) {
        if (road.cls !== anchor.cls) continue;
        const had = claimed.get(road);
        if (!had || d < had.d) claimed.set(road, { site, d });
      }
    }
    for (const [road, { site, d }] of claimed) {
      const b = this.baseOf(road);
      const pull = PULL_NEAR + (PULL_FAR - PULL_NEAR) * Math.min(1, d / SITE_REACH_M);
      const v = (site.mph[slot] as number) * MPH;
      road.speed = Math.min(b.speed * SPEED_CLAMP[1], Math.max(b.speed * SPEED_CLAMP[0], b.speed + (v - b.speed) * pull));
      const flow = site.flow[slot];
      if (flow != null && v > 1) {
        const perKm = flow / (v * 3.6); // vehicles per kilometre in this direction: flow over speed
        road.density = Math.min(b.density * DENSITY_CLAMP[1], Math.max(b.density * DENSITY_CLAMP[0], perKm));
        road.timed = true;
      }
      stats.siteRoads++;
    }
  }

  private applyIncidents(net: Network, inside: (x: number, y: number) => boolean, stats: ApplyStats) {
    if (!this.incidents.length) return;
    const effects = new Map<Road, Effect>();
    const hit = (road: Road, speed: number, density: number) => {
      const e = effects.get(road);
      if (e) {
        e.speed = Math.min(e.speed, speed);
        e.density = Math.min(e.density, density);
      } else effects.set(road, { speed, density });
    };
    for (const inc of this.incidents) {
      if (!inside(inc.x, inc.y)) continue;
      const sev = inc.severity;
      const speed = inc.closed ? CLOSED_SPEED_LEFT : SPEED_LEFT[sev];
      const density = inc.closed ? 0 : DENSITY_LEFT[sev];
      if (speed >= 1 && density >= 1) continue;
      // The road the disruption sits on: the nearest one that is not a service road.
      let lead: Road | null = null;
      let leadD = Infinity;
      const candidates: { road: Road; d: number }[] = [];
      for (const r of net.roads) {
        if (r.cls === "service" || !near(r, inc.x, inc.y, 200)) continue;
        const d = nearest(r, inc.x, inc.y).d;
        candidates.push({ road: r, d });
        if (d < leadD) {
          leadD = d;
          lead = r;
        }
      }
      if (!lead || leadD > 60) continue; // not on a road drawn here
      const leadRank = RANK[lead.cls] ?? 0;
      if (inc.mrings) {
        // TfL drew the stretch: every road mostly inside it.
        for (const { road } of candidates) {
          if (this.mostlyInside(road, inc.mrings)) hit(road, speed, density);
        }
        hit(lead, speed, density);
      } else {
        const reach = POINT_REACH_M[sev] || 40;
        for (const { road, d } of candidates) {
          if (d <= reach && (road === lead || (road.cls === lead.cls && d <= reach))) hit(road, speed, density);
        }
      }
      // A corridor TfL rates moderate or worse is slow beyond the disruption itself.
      let corridor = 0;
      for (const id of inc.corridors) corridor = Math.max(corridor, this.severityOfCorridor.get(id.toLowerCase()) ?? 0);
      if (corridor >= 2) {
        for (const { road, d } of candidates) {
          if (d <= CORRIDOR_REACH_M && (RANK[road.cls] ?? 0) >= leadRank && road.cls === lead.cls) hit(road, SPEED_LEFT[corridor], DENSITY_LEFT[corridor]);
        }
      }
    }
    for (const [road, e] of effects) {
      road.speed *= e.speed;
      road.density *= e.density;
      stats.incidentRoads++;
      if (e.density === 0) stats.closedRoads++;
    }
  }

  // Most of the road's points (its corners and the middle of each stretch) lie inside the polygon.
  private mostlyInside(road: Road, rings: [number, number][][]): boolean {
    let total = 0;
    let within = 0;
    const test = (x: number, y: number) => {
      total++;
      if (rings.some((ring) => inRing(ring, x, y))) within++;
    };
    for (let i = 0; i < road.xs.length; i++) {
      test(road.xs[i], road.ys[i]);
      if (i + 1 < road.xs.length) test((road.xs[i] + road.xs[i + 1]) / 2, (road.ys[i] + road.ys[i + 1]) / 2);
    }
    return within / total > 0.5;
  }
}
