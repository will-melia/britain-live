// TfL gives one prediction per train per upcoming station. These turn that into one line per
// train. No imports, so node --test can load it.

export type Train = {
  mode: string;
  line: string;
  lineId: string;
  id: string; // TfL vehicleId; only unique within a line
  nextStation: string;
  expectedArrival: string; // ISO time
  platform: string;
  destination: string;
  location: string; // TfL's own words, Underground only
  stops: { id: string; at: number }[]; // stations still ahead, soonest first (TfL station ids)
};

type Row = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const short = (name: string) => name.replace(/ (Underground|Rail|DLR) Station$/, "");
// Predictions this far in the past are for stations the train has probably left.
const PASSED_MS = 60_000;

export function toTrains(rows: unknown[], now: number): Train[] {
  const byTrain = new Map<string, Row[]>();
  for (const raw of rows) {
    const r = raw as Row;
    const id = str(r.vehicleId);
    // "000" is what TfL sends when it cannot identify the train.
    if (!id || id === "000" || !str(r.lineId) || Number.isNaN(Date.parse(str(r.expectedArrival)))) continue;
    const key = `${str(r.lineId)}|${id}`;
    const list = byTrain.get(key);
    if (list) list.push(r);
    else byTrain.set(key, [r]);
  }

  const at = (r: Row) => Date.parse(str(r.expectedArrival));
  const trains = [...byTrain.values()].map((list): Train => {
    list.sort((a, b) => at(a) - at(b));
    const r = list.find((x) => at(x) >= now - PASSED_MS) ?? list[list.length - 1];
    return {
      mode: str(r.modeName),
      line: str(r.lineName),
      lineId: str(r.lineId),
      id: str(r.vehicleId),
      nextStation: short(str(r.stationName)),
      expectedArrival: str(r.expectedArrival),
      platform: str(r.platformName),
      destination: short(str(r.destinationName) || str(r.towards)),
      location: str(r.currentLocation),
      stops: list
        .filter((x) => at(x) >= now - PASSED_MS && str(x.naptanId))
        .map((x) => ({ id: str(x.naptanId), at: at(x) }))
        .filter((s, i, all) => all.findIndex((o) => o.id === s.id) === i),
    };
  });
  return trains.sort((a, b) => a.line.localeCompare(b.line) || a.id.localeCompare(b.id));
}

export function formatTrains(trains: Train[], fetchedAt: string, now: number): string {
  const counts = new Map<string, number>();
  for (const t of trains) counts.set(t.mode, (counts.get(t.mode) ?? 0) + 1);
  const summary = [...counts].map(([mode, n]) => `${mode} ${n}`).join(", ");
  const age = Math.round((now - Date.parse(fetchedAt)) / 1000);
  const lines = trains.map((t) => {
    const secs = Math.round((Date.parse(t.expectedArrival) - now) / 1000);
    const due = secs < 30 ? "due" : `in ${Math.ceil(secs / 60)} min`;
    const platform = /^\w{1,3}$/.test(t.platform) ? `platform ${t.platform}` : t.platform;
    return [
      `  ${t.line} ${t.id}`,
      `next ${t.nextStation} (${due})`,
      platform,
      t.destination && `to ${t.destination}`,
      t.location,
    ]
      .filter(Boolean)
      .join(" | ");
  });
  return [`[trains] ${trains.length} trains (${summary}), data ${age}s old. Powered by TfL Open Data.`, ...lines].join("\n");
}
