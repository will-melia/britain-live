import type * as maplibregl from "maplibre-gl";

// The detail card shared by ships, aircraft, river gauges and floods, styled by .info-card in
// globals.css. Text from upstream feeds only ever goes in as textContent.

export function el(tag: string, className: string, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function box(className: string, ...children: Node[]) {
  const node = el("div", className);
  node.append(...children);
  return node;
}

// Static markup and numbers only: never pass upstream text in here.
export function art(className: string, markup: string) {
  const node = el("div", className);
  node.innerHTML = markup;
  return node;
}

export function field(label: string, value: string, missing = "Not sent") {
  return box("card-field", el("span", "card-label", label), el("span", value ? "card-value" : "card-value card-missing", value || missing));
}

export function stat(value: string, label: string) {
  return box("card-stat", el("span", "card-big", value), el("span", "card-label", label));
}

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export function compassStat(course: number | null) {
  const needle =
    course === null
      ? `<circle cx="20" cy="20" r="2.5" class="card-needle"/>`
      : `<path d="M20 7l6 20-6-4-6 4z" class="card-needle" transform="rotate(${Math.round(course)} 20 20)"/>`;
  return box(
    "card-stat",
    art(
      "card-compass",
      `<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="17" class="card-dial"/>` +
        `<path d="M20 3v4M20 33v4M3 20h4M33 20h4" class="card-ticks"/>${needle}</svg>`,
    ),
    el("span", "card-label", course === null ? "no course" : `${POINTS[Math.round(course / 45) % 8]} ${Math.round(course)}°`),
  );
}

export function country(code: string) {
  if (!code) return null;
  return {
    emoji: String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)),
    name: new Intl.DisplayNames(["en-GB"], { type: "region" }).of(code) ?? code,
  };
}

type Card = {
  colour: string;
  emoji?: string;
  title: string;
  subtitle: string;
  scene: string; // static SVG markup
  pill: { text: string; live: boolean }; // live: green blinking dot
  stats: Node[]; // three tiles
  route?: [Node, Node]; // two fields with an arrow between
  stops?: Node[]; // fields listed down a line, instead of route
  details: Node[];
  note?: { label: string; text: string };
  foot: string;
};

export function infoCard(c: Card): HTMLElement {
  const card = el("article", "info-card");
  card.style.setProperty("--accent", c.colour);
  const title = box("card-title", el("h3", "", c.title), el("p", "", c.subtitle));
  card.append(
    box("card-head", ...(c.emoji ? [el("span", "card-flag", c.emoji)] : []), title),
    box("card-scene", art("", c.scene), el("span", c.pill.live ? "card-pill card-pill-moving" : "card-pill", c.pill.text)),
    box("card-stats", ...c.stats),
    ...(c.route ? [box("card-voyage", c.route[0], el("span", "card-arrow", "→"), c.route[1])] : []),
    ...(c.stops ? [box("card-stops", ...c.stops)] : []),
    box("card-grid", ...c.details),
    ...(c.note ? [box("card-note", el("span", "card-label", c.note.label), el("p", "", c.note.text))] : []),
    el("p", "card-foot", c.foot),
  );
  return card;
}

// MapLibre cannot keep a tall popup on screen by itself, so nudge the map until the card fits.
// Waits for any flight already under way, which a pan would otherwise cancel.
export function fitPopup(map: maplibregl.Map, popup: maplibregl.Popup) {
  const nudge = () => {
    const card = popup.getElement()?.getBoundingClientRect();
    if (!card) return;
    const view = map.getContainer().getBoundingClientRect();
    const pad = 12;
    const over = (start: number, end: number, min: number, max: number) =>
      start < min + pad ? start - min - pad : end > max - pad ? Math.min(end - max + pad, start - min - pad) : 0;
    const dx = over(card.left, card.right, view.left, view.right);
    const dy = over(card.top, card.bottom, view.top, view.bottom);
    if (dx || dy) map.panBy([dx, dy], { duration: 300 });
  };
  // Terrain loading after a flight can shift the popup, so check once more when the map settles.
  const settle = () => {
    if (map.isMoving()) return void map.once("moveend", settle);
    nudge();
    map.once("idle", nudge);
  };
  requestAnimationFrame(settle);
}
