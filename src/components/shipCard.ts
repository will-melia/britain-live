import type { Ship, ShipKind } from "@/lib/shipsParse";
import { compassStat, country, field, infoCard, stat } from "./infoCard";
import { waves } from "./cardArt";

export const KINDS: Record<ShipKind, { label: string; colour: string }> = {
  cargo: { label: "Cargo ship", colour: "#f59e0b" },
  tanker: { label: "Tanker", colour: "#ef4444" },
  passenger: { label: "Ferry / passenger", colour: "#a855f7" },
  fishing: { label: "Fishing boat", colour: "#22c55e" },
  leisure: { label: "Sail / pleasure", colour: "#e2e8f0" },
  other: { label: "Vessel", colour: "#94a3b8" },
};

// Side-on silhouettes, bow to the right, waterline at y=44. Static markup only.
const HULL = "M14 32h136l-12 14H26z";
const SHAPES: Record<ShipKind, string> = {
  cargo: `<path d="${HULL}"/><path d="M20 32V14h16v18M24 14V8h6v6"/><path d="M44 32V22h20v10M68 32V18h20v14M92 32V22h20v10M116 32V25h18v7"/>`,
  tanker: `<path d="${HULL}"/><path d="M20 32V16h18v16M25 16V9h7v7"/><path d="M46 32a14 9 0 0 1 28 0M78 32a14 9 0 0 1 28 0M110 32a14 9 0 0 1 28 0"/><path d="M44 21h90v2H44z"/>`,
  passenger: `<path d="${HULL}"/><path d="M28 32V24h104l-8 8zM38 24v-8h76l8 8zM50 16v-6h44l8 6zM60 10l3-7h12l2 7z"/>`,
  fishing: `<path d="M34 30h92l-14 16H48z"/><path d="M50 30V16h24v14M60 16V6h3v10"/><path d="M96 30 86 6h3l14 24M89 8l30 14-1 2-30-13z"/>`,
  leisure: `<path d="M38 36h88l-16 10H52z"/><path d="M80 34V4l34 30zM76 34 46 34 76 10z"/>`,
  other: `<path d="M24 30h116l-14 16H38z"/><path d="M48 30V18h38l8 12M62 18V8h4v10"/>`,
};

const scene = (kind: ShipKind) =>
  `<svg viewBox="0 0 160 56" aria-hidden="true">` +
  `<g class="card-art">${SHAPES[kind]}</g>${waves(43, 47)}</svg>`;

export function shipCard(ship: Ship, now: number): HTMLElement {
  const { label, colour } = KINDS[ship.kind];
  const flag = country(ship.flag);
  const moving = (ship.knots ?? 0) > 0.5;
  const mins = Math.max(0, Math.round((now - Date.parse(ship.seenAt)) / 60_000));

  return infoCard({
    colour,
    emoji: flag?.emoji,
    title: ship.name || "Unnamed vessel",
    subtitle: flag ? `${label} · ${flag.name}` : label,
    scene: scene(ship.kind),
    pill: { text: ship.status || (moving ? "Moving" : "Not moving"), live: moving },
    stats: [
      stat(ship.knots === null ? "–" : ship.knots.toFixed(1), "knots"),
      compassStat(ship.course),
      stat(ship.lengthM === null ? "–" : String(ship.lengthM), ship.widthM === null ? "metres long" : `× ${ship.widthM} metres`),
    ],
    route: [field("Destination", ship.destination), field("Arrival (UTC)", ship.eta)],
    details: [
      field("Draught", ship.draughtM === null ? "" : `${ship.draughtM} m`),
      field("Callsign", ship.callsign),
      field("IMO", ship.imo === null ? "" : String(ship.imo)),
      field("MMSI", String(ship.mmsi)),
    ],
    foot: `Heard ${mins < 1 ? "just now" : `${mins} min ago`} via ${ship.source}. Name and voyage details are typed in by the crew.`,
  });
}
