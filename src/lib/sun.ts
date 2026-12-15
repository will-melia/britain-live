// Sun position and modelled daylight. All numbers come from code (no feed, no network).

const RAD = Math.PI / 180;

/** Sun elevation above the horizon in degrees (no refraction), for a time and place. */
export function sunElevation(date: Date, latDeg: number, lonDeg: number): number {
  const n = date.getTime() / 86_400_000 + 2440587.5 - 2451545.0; // days since J2000
  const L = (280.46 + 0.9856474 * n) % 360; // mean longitude
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD; // mean anomaly
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD; // ecliptic longitude
  const eps = (23.439 - 0.0000004 * n) * RAD;
  const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const gmst = (280.46061837 + 360.98564736629 * n) % 360;
  const hourAngle = (gmst + lonDeg) * RAD - ra;
  const lat = latDeg * RAD;
  const s = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(hourAngle);
  return Math.asin(Math.min(1, Math.max(-1, s))) / RAD;
}

// Typical ground illuminance (lux) by sun elevation, clear sky, no moon, no street lighting.
// Anchors from standard references: sunrise ~400 lux, end of civil twilight ~3.4 lux.
const LUX_TABLE: [elevation: number, lux: number][] = [
  [-90, 0.0002],
  [-18, 0.002],
  [-12, 0.03],
  [-6, 3.4],
  [0, 400],
  [10, 20_000],
  [30, 65_000],
  [60, 100_000],
  [90, 110_000],
];

/** Modelled outdoor light level in lux for a sun elevation (clear sky, no moon). */
export function luxForElevation(elevationDeg: number): number {
  const t = LUX_TABLE;
  if (elevationDeg <= t[0][0]) return t[0][1];
  if (elevationDeg >= t[t.length - 1][0]) return t[t.length - 1][1];
  for (let i = 1; i < t.length; i++) {
    if (elevationDeg <= t[i][0]) {
      const [e0, l0] = t[i - 1];
      const [e1, l1] = t[i];
      const f = (elevationDeg - e0) / (e1 - e0);
      return Math.exp(Math.log(l0) + f * (Math.log(l1) - Math.log(l0))); // log-linear
    }
  }
  return t[t.length - 1][1];
}

export type LightPhase = "Day" | "Golden hour" | "Civil twilight" | "Nautical twilight" | "Astronomical twilight" | "Night";

export function lightPhase(elevationDeg: number): LightPhase {
  if (elevationDeg >= 6) return "Day";
  if (elevationDeg >= 0) return "Golden hour";
  if (elevationDeg >= -6) return "Civil twilight";
  if (elevationDeg >= -12) return "Nautical twilight";
  if (elevationDeg >= -18) return "Astronomical twilight";
  return "Night";
}

/** 0 = full daylight, 1 = full night. Smooth between sun at +4 degrees and -14 degrees. */
export function darkness(elevationDeg: number): number {
  const t = Math.min(1, Math.max(0, (4 - elevationDeg) / 18));
  return t * t * (3 - 2 * t);
}

export function formatLux(lux: number): string {
  if (lux >= 1000) return `${Math.round(lux / 100) / 10}k`;
  if (lux >= 10) return String(Math.round(lux));
  if (lux >= 1) return lux.toFixed(1);
  if (lux >= 0.01) return lux.toFixed(2);
  return lux.toFixed(4);
}
