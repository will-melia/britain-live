import type { Ship, ShipKind } from "@/lib/shipsParse";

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

const waves = (y: number) => `M-40 ${y}q10-5 20 0${" t20 0".repeat(13)}V60H-40z`;

const scene = (kind: ShipKind) =>
  `<svg viewBox="0 0 160 56" aria-hidden="true">` +
  `<g class="ship-art">${SHAPES[kind]}</g>` +
  `<path class="ship-wave ship-wave-back" d="${waves(43)}"/><path class="ship-wave" d="${waves(47)}"/></svg>`;

const compass = (course: number | null) =>
  `<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" class="ship-dial"/>` +
  `<path d="M20 3v4M20 33v4M3 20h4M33 20h4" class="ship-ticks"/>` +
  (course === null
    ? `<circle cx="20" cy="20" r="2.5" class="ship-needle"/>`
    : `<path d="M20 7l6 20-6-4-6 4z" class="ship-needle" transform="rotate(${Math.round(course)} 20 20)"/>`) +
  `</svg>`;

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

function country(code: string) {
  if (!code) return null;
  return {
    emoji: String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)),
    name: new Intl.DisplayNames(["en-GB"], { type: "region" }).of(code) ?? code,
  };
}

// Names, destinations and callsigns come from upstream, so they only ever go in as textContent.
function el(tag: string, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function box(className: string, ...children: Node[]) {
  const node = el("div", className);
  node.append(...children);
  return node;
}

function art(className: string, markup: string) {
  const node = el("div", className);
  node.innerHTML = markup;
  return node;
}

function field(label: string, value: string) {
  return box("ship-field", el("span", "ship-label", label), el("span", value ? "ship-value" : "ship-value ship-missing", value || "Not sent"));
}

export function shipCard(ship: Ship, now: number): HTMLElement {
  const { label, colour } = KINDS[ship.kind];
  const flag = country(ship.flag);
  const moving = (ship.knots ?? 0) > 0.5;
  const mins = Math.max(0, Math.round((now - Date.parse(ship.seenAt)) / 60_000));

  const card = el("article", "ship-card");
  card.style.setProperty("--ship", colour);

  const title = box("ship-title", el("h3", "", ship.name || "Unnamed vessel"), el("p", "", flag ? `${label} · ${flag.name}` : label));
  const header = box("ship-head", ...(flag ? [el("span", "ship-flag", flag.emoji)] : []), title);

  const status = el("span", moving ? "ship-pill ship-pill-moving" : "ship-pill", ship.status || (moving ? "Moving" : "Not moving"));

  const speed = box(
    "ship-stat",
    el("span", "ship-big", ship.knots === null ? "–" : ship.knots.toFixed(1)),
    el("span", "ship-label", "knots"),
  );
  const heading = box(
    "ship-stat",
    art("ship-compass", compass(ship.course)),
    el("span", "ship-label", ship.course === null ? "no course" : `${POINTS[Math.round(ship.course / 45) % 8]} ${Math.round(ship.course)}°`),
  );
  const size = box(
    "ship-stat",
    el("span", "ship-big", ship.lengthM === null ? "–" : String(ship.lengthM)),
    el("span", "ship-label", ship.widthM === null ? "metres long" : `× ${ship.widthM} metres`),
  );

  const voyage = box(
    "ship-voyage",
    field("Destination", ship.destination),
    el("span", "ship-arrow", "→"),
    field("Arrival (UTC)", ship.eta),
  );

  const details = box(
    "ship-grid",
    field("Draught", ship.draughtM === null ? "" : `${ship.draughtM} m`),
    field("Callsign", ship.callsign),
    field("IMO", ship.imo === null ? "" : String(ship.imo)),
    field("MMSI", String(ship.mmsi)),
  );

  card.append(
    header,
    box("ship-scene", art("", scene(ship.kind)), status),
    box("ship-stats", speed, heading, size),
    voyage,
    details,
    el("p", "ship-foot", `Heard ${mins < 1 ? "just now" : `${mins} min ago`} via ${ship.source}. Name and voyage details are typed in by the crew.`),
  );
  return card;
}
