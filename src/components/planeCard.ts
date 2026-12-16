import { emergencyFromSquawk, isHelicopter, registrationCountry, typeName } from "@/lib/aircraft";
import { airlineFromCallsign } from "@/lib/airlines";
import { compassStat, country, field, infoCard, stat } from "./infoCard";

export type Plane = {
  icao24: string;
  callsign: string | null;
  lat: number;
  lon: number;
  altM: number | null; // metres above sea level, null when the feed gives none
  onGround: boolean;
  speedMs: number | null;
  headingDeg: number | null; // direction of travel, degrees clockwise from north
  registration: string | null;
  aircraftType: string | null;
  vertRateMs: number | null;
  posAgeSec: number | null; // how old the position already was when the server fetched it
  category?: string | null;
  squawk?: string | null;
};

const M_TO_FT = 3.28084;
const MS_TO_KT = 1.94384;
const PLANE_COLOUR = "#fbbf24";
const HELICOPTER_COLOUR = "#2dd4bf"; // the card only; on the map they look like planes

// Side-on silhouettes, nose to the right. Static markup only.
const AIRLINER =
  `<g class="card-art card-hover"><path d="M22 28q0-6 10-6h92q20 1 22 7-2 6-22 6H42q-14 0-20-7z"/>` +
  `<path d="M28 23 18 6h11l19 17zM70 31 52 50h11l36-18zM30 27l-16 6h9l19-5z"/><rect x="78" y="35" width="22" height="7" rx="3.5"/></g>`;
const HELICOPTER =
  `<g class="card-art card-hover"><path d="M62 24q4-7 20-7h14q26 2 28 17-4 7-22 7H80q-12-1-16-9L24 26v-6z"/>` +
  `<path d="M24 26 14 10h8l12 14zM87 11h5v7h-5zM76 41l-4 7M108 41l4 7" stroke="var(--accent)" stroke-width="2"/>` +
  `<path d="M60 49h62q5 0 7-4" fill="none" stroke="var(--accent)" stroke-width="2.5"/>` +
  `<rect class="card-rotor" x="42" y="9" width="96" height="2.5" rx="1"/>` +
  `<circle cx="19" cy="17" r="8" fill="none" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3 3"/></g>`;

const cloud = (x: number, y: number) => `M${x} ${y}q4-9 13-5 7-8 16 0 10-1 10 7H${x - 4}q-1-3 4-2z`;
const clouds = (x: number, y: number) => `${cloud(x, y)}${cloud(x + 160, y)}`;

const scene = (art: string) =>
  `<svg viewBox="0 0 160 56" aria-hidden="true">` +
  `<path class="card-cloud card-cloud-far" d="${clouds(100, 18)}"/>${art}` +
  `<path class="card-cloud" d="${clouds(18, 50)}"/></svg>`;

const ago = (sec: number) => (sec < 90 ? `${Math.round(sec)} s` : `${Math.round(sec / 60)} min`);

export function planeCard(plane: Plane, positionAgeSec: number): HTMLElement {
  const heli = isHelicopter(plane.category, plane.aircraftType);
  const flag = country(registrationCountry(plane.registration));
  const airline = airlineFromCallsign(plane.callsign);
  const model = typeName(plane.aircraftType) ?? plane.aircraftType ?? "";
  const kind = heli ? "Helicopter" : "Plane";
  const rate = plane.vertRateMs;
  const climb = rate === null ? null : Math.abs(rate) < 0.5 ? 0 : Math.sign(rate);
  const emergency = emergencyFromSquawk(plane.squawk);
  const vertical = climb === null ? "" : climb === 0 ? "Level" : `${Math.abs(Math.round(rate! * M_TO_FT * 60)).toLocaleString("en-GB")} ft/min ${climb > 0 ? "up" : "down"}`;
  const state = plane.onGround ? "On the ground" : climb === 1 ? "Climbing" : climb === -1 ? "Descending" : "Flying";

  return infoCard({
    colour: heli ? HELICOPTER_COLOUR : PLANE_COLOUR,
    emoji: flag?.emoji,
    title: plane.callsign ?? plane.registration ?? plane.icao24.toUpperCase(),
    subtitle: flag ? `${kind} · ${flag.name}` : kind,
    scene: scene(heli ? HELICOPTER : AIRLINER),
    pill: { text: emergency ?? state, live: !plane.onGround },
    stats: [
      stat(plane.altM === null ? "–" : Math.round(plane.altM * M_TO_FT).toLocaleString("en-GB"), "feet up"),
      compassStat(plane.headingDeg),
      stat(plane.speedMs === null ? "–" : String(Math.round(plane.speedMs * MS_TO_KT)), "knots"),
    ],
    route: [field("Operator", airline ?? "", "Not known"), field("Aircraft", model)],
    details: [
      field("Registration", plane.registration ?? ""),
      field("Vertical", vertical),
      field("Squawk", plane.squawk ?? ""),
      field("ICAO hex", plane.icao24.toUpperCase()),
    ],
    foot: `Position about ${ago(positionAgeSec)} old, via adsb.lol (ODbL 1.0). Movement since then is estimated.`,
  });
}
