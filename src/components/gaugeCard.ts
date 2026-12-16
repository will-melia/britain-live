import { ENV_AGENCY } from "@/lib/feeds";
import type { RiverLevel } from "@/lib/floodsParse";
import { waves } from "./cardArt";
import { field, infoCard, stat } from "./infoCard";

const COLOUR = "#38bdf8";

export const when = (iso: string) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

export const EA_NOTE = `${ENV_AGENCY.attribution} England only, not for safety-critical use and not an official warning service.`;

// A side view of the river: water drawn at the current level against the station's typical range.
// Without a range there is no scale to draw against, so the water sits in the middle.
function scene({ value, typicalLow: low, typicalHigh: high }: RiverLevel) {
  let water = 30;
  let band = "";
  if (low !== null && high !== null && high > low) {
    const room = (high - low) * 0.6;
    const bottom = Math.min(value, low - room);
    const top = Math.max(value, high + room);
    const y = (v: number) => Math.round((48 - ((v - bottom) / (top - bottom)) * 38) * 10) / 10;
    water = y(value);
    band =
      `<rect class="card-band" x="0" y="${y(high)}" width="160" height="${y(low) - y(high)}"/>` +
      `<text class="card-svg-text" x="22" y="${y(high) - 2}">TYPICAL</text>`;
  }
  const ticks = Array.from({ length: 11 }, (_, i) => `M8 ${6 + i * 5}h${i % 2 ? 4 : 7}`).join("");
  return (
    `<svg viewBox="0 0 160 56" aria-hidden="true">${waves(water, water + 4)}${band}` +
    `<path class="card-staff" d="M8 4v52${ticks}"/></svg>`
  );
}

export function gaugeCard(level: RiverLevel): HTMLElement {
  const { value, unit, typicalLow: low, typicalHigh: high, previous, recordHigh } = level;
  const position =
    low === null || high === null ? "No typical range" : value > high ? "Above typical" : value < low ? "Below typical" : "Typical level";
  const change = previous ? value - previous.value : null;
  const trend = change === null ? null : Math.abs(change) < 0.005 ? "steady" : change > 0 ? "rising" : "falling";
  const metres = (v: number | null) => (v === null ? "" : `${v.toFixed(2)} ${unit}`);

  return infoCard({
    colour: COLOUR,
    emoji: "💧",
    title: level.name || "River gauge",
    subtitle: `River gauge · ${level.river}`,
    scene: scene(level),
    pill: { text: position, live: true },
    stats: [
      stat(value.toFixed(2), unit || "level"),
      stat(trend === "rising" ? "▲" : trend === "falling" ? "▼" : trend === "steady" ? "▬" : "–", trend ?? "no trend yet"),
      stat(recordHigh === null ? "–" : recordHigh.toFixed(2), "record high"),
    ],
    route: [field("Typical low", metres(low), "Not published"), field("Typical high", metres(high), "Not published")],
    details: [
      field("Near", level.town),
      field("Measured", when(level.at)),
      field(
        "Change",
        previous && change !== null ? `${change >= 0 ? "+" : ""}${change.toFixed(2)} ${unit} since ${when(previous.at)}` : "",
        "Waiting for next reading",
      ),
      field("River", level.river),
    ],
    foot: EA_NOTE,
  });
}
