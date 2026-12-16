import type { PlacedTrain } from "@/lib/trainPlaces";
import { field, infoCard, stat } from "./infoCard";

// TfL's line colours.
export const LINE_COLOURS: Record<string, string> = {
  bakerloo: "#b36305",
  central: "#e32017",
  circle: "#ffd300",
  district: "#00782a",
  "hammersmith-city": "#f3a9bb",
  jubilee: "#a0a5a9",
  metropolitan: "#9b0056",
  northern: "#000000",
  piccadilly: "#003688",
  victoria: "#0098d4",
  "waterloo-city": "#95cdba",
  elizabeth: "#6950a1",
  liberty: "#5d6061",
  lioness: "#faa61a",
  mildmay: "#0071bc",
  suffragette: "#18a95d",
  weaver: "#9b1d20",
  windrush: "#dc241f",
  tram: "#5fb526",
};
export const OTHER_COLOUR = "#94a3b8";

// The darkest lines cannot be read as text on the card, so it uses a lighter shade of them.
const CARD_COLOURS: Record<string, string> = {
  northern: "#cbd5e1",
  piccadilly: "#60a5fa",
  district: "#4ade80",
  metropolitan: "#f472b6",
  weaver: "#f87171",
  elizabeth: "#a78bfa",
  liberty: "#cbd5e1",
};

const MODES: Record<string, string> = {
  tube: "London Underground",
  overground: "London Overground",
  "elizabeth-line": "Elizabeth line",
  tram: "London Trams",
};

// A side-on train, front to the right, on its rails. Static markup only.
const SCENE =
  `<svg viewBox="0 0 160 56" aria-hidden="true">` +
  `<g class="card-art"><path d="M14 16h112q18 2 22 20v8H14z"/>` +
  `<path d="M22 22h16v9H22zM44 22h16v9H44zM66 22h16v9H66zM88 22h16v9H88zM112 22h13q9 2 12 9h-25z" fill="#0b1220"/>` +
  `<circle cx="34" cy="45" r="4"/><circle cx="54" cy="45" r="4"/><circle cx="112" cy="45" r="4"/><circle cx="132" cy="45" r="4"/></g>` +
  `<path d="M0 51h160" stroke="#64748b" stroke-width="2"/></svg>`;

const platform = (text: string) => text.match(/Platform (\w+)/)?.[1] ?? (/^\w{1,3}$/.test(text) ? text : "–");

export function trainCard(train: PlacedTrain, ageSec: number): HTMLElement {
  const direction = train.platform.match(/^(North|South|East|West)bound/)?.[1];
  const where = train.atStation
    ? "The train is drawn at the current station, pointing the way the train runs."
    : train.previousId
      ? "The train's place between stations is estimated from when TfL expects the train."
      : "Where it came from is not known, so it is shown at the next station.";
  // Already counted from when the server answered, so the data's age is not taken off again.
  const due = train.dueSec;
  return infoCard({
    colour: CARD_COLOURS[train.lineId] ?? LINE_COLOURS[train.lineId] ?? OTHER_COLOUR,
    title: train.mode === "tram" ? "Tram" : /line$/i.test(train.line) ? train.line : `${train.line} line`,
    subtitle: `${MODES[train.mode] ?? train.mode}${train.destination ? ` · to ${train.destination}` : ""}`,
    scene: SCENE,
    pill: { text: train.atStation ? "At station" : "Between stations", live: !train.atStation },
    stats: [
      stat(due < 30 ? "Due" : String(Math.ceil(due / 60)), due < 30 ? "next stop" : "min to next"),
      stat(platform(train.platform), "platform"),
      stat(direction?.[0] ?? "–", direction ? `${direction}bound` : "direction"),
    ],
    stops: [
      field("Previous station", train.previous ?? "", "Not known"),
      field("Current station", train.current ?? "", "Between stations"),
      field("Next station", train.next ?? "", "Ends here"),
    ],
    details: [field("Train", train.id), field("TfL says", train.location)],
    foot: `${where} Data about ${Math.round(ageSec)} s old. Powered by TfL Open Data.`,
  });
}
