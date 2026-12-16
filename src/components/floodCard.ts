import type { Flood, FloodSeverity } from "@/lib/floodsParse";
import { waves } from "./cardArt";
import { EA_NOTE, when } from "./gaugeCard";
import { field, infoCard, stat } from "./infoCard";

const COLOURS: Record<FloodSeverity, string> = { 1: "#ef4444", 2: "#f97316", 3: "#facc15" };

const rain = Array.from({ length: 14 }, (_, i) => `M${12 + i * 12} ${(i * 17) % 22 - 8}l-3 9`).join("");

// A house standing in flood water; the worse the warning, the higher the water.
const scene = (severity: FloodSeverity) => {
  const water = 30 + severity * 4;
  return (
    `<svg viewBox="0 0 160 56" aria-hidden="true"><path class="card-rain" d="${rain}"/>` +
    `<path class="card-art" fill-rule="evenodd" d="M56 28 80 9l24 19h-6v24H62V28zM68 31v8h8v-8zm16 0v8h8v-8z"/>` +
    `${waves(water, water + 4)}</svg>`
  );
};

// "8 Dec, 07:00" split into a big time and a small date.
function timeStat(iso: string, label: string) {
  const [date = "", time = ""] = when(iso).split(", ");
  return stat(time || "–", date ? `${label} ${date}` : label);
}

export function floodCard(flood: Flood): HTMLElement {
  const card = infoCard({
    colour: COLOURS[flood.severity],
    emoji: flood.severity === 3 ? "🌊" : "⚠️",
    title: flood.area,
    subtitle: `${flood.severityLabel}${flood.tidal ? " · tidal" : ""}`,
    scene: scene(flood.severity),
    pill: { text: flood.severityLabel, live: true },
    stats: [
      timeStat(flood.raisedAt, "raised"),
      timeStat(flood.changedAt ?? "", "changed"),
      stat(flood.tidal ? "Tidal" : "River", "flood type"),
    ],
    route: [field("River or sea", flood.water), field("County", flood.county ?? "")],
    details: [field("Area team", flood.team ?? ""), field("Area code", flood.id)],
    note: flood.message ? { label: "Environment Agency says", text: flood.message } : undefined,
    foot: EA_NOTE,
  });
  card.classList.add("card-flood");
  return card;
}
