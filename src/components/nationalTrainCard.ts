import type { MovingNationalTrain } from "@/app/api/national-trains/positions/route";
import type { TrainKind } from "@/lib/nationalTrainPlaces";
import { compassStat, field, infoCard, stat } from "./infoCard";

export const KINDS: Record<TrainKind, { colour: string; label: string }> = {
  passenger: { colour: "#38bdf8", label: "Passenger" },
  freight: { colour: "#f59e0b", label: "Freight" },
  other: { colour: "#a8b3c4", label: "Empty or engineering" },
};

// A side-on train, front to the right, on its rails. Static markup only.
const SCENE =
  `<svg viewBox="0 0 160 56" aria-hidden="true">` +
  `<g class="card-art"><path d="M14 16h112q18 2 22 20v8H14z"/>` +
  `<path d="M22 22h16v9H22zM44 22h16v9H44zM66 22h16v9H66zM88 22h16v9H88zM112 22h13q9 2 12 9h-25z" fill="#0b1220"/>` +
  `<circle cx="34" cy="45" r="4"/><circle cx="54" cy="45" r="4"/><circle cx="112" cy="45" r="4"/><circle cx="132" cy="45" r="4"/></g>` +
  `<path d="M0 51h160" stroke="#64748b" stroke-width="2"/></svg>`;

export function nationalTrainCard(
  train: MovingNationalTrain,
  heading: number | null,
  sinceFetchSec: number,
): HTMLElement {
  const [minutes, , direction] = train.variation.split(" "); // "3 min late", or "on time"
  const late = /^\d+$/.test(minutes);
  const age = train.ageSec + sinceFetchSec;
  return infoCard({
    colour: KINDS[train.kind].colour,
    title: `Train ${train.headcode}`,
    subtitle: `National Rail · ${KINDS[train.kind].label}`,
    scene: SCENE,
    pill: { text: train.atStation ? "At station" : "Between stations", live: !train.atStation },
    stats: [
      late ? stat(minutes, `min ${direction}`) : stat("–", train.variation || "timing"),
      stat(train.platform || "–", "platform"),
      compassStat(heading),
    ],
    stops: [
      field("Previous station", train.previous ?? "", "Not known"),
      field("Current station", train.current ?? "", "Between stations"),
      field("Next station", train.next ?? "", "Not known"),
    ],
    details: [field("Headcode", train.headcode), field("Last report", train.event === "arrived" ? "Arrived" : "Departed")],
    foot:
      `${train.leg?.state === "moving" ? "Position on the track is estimated" : "The train is drawn at the station"}. Reported ` +
      `${age < 90 ? `${age} s` : `${Math.round(age / 60)} min`} ago. Contains public sector information licensed ` +
      `under the Open Government Licence v3.0 (Network Rail; NaPTAN, Department for Transport).`,
  });
}
