// Turns Network Rail TRUST movement messages into one line per running train. TRUST reports
// where a train has just been, not where it is, and is not GPS. No imports, so node --test can
// load it.

export type Place = { name: string; crs: string };

export type NationalTrain = {
  id: string; // TRUST train id, unique for the day
  headcode: string; // the four-character code railway staff use, e.g. 2D43
  event: "arrived" | "departed";
  stanox: string; // location number of the report
  platform: string;
  variation: string; // "on time", "3 min late"...
  nextStanox: string;
  nextRunMins: number | null;
  reportedAt: number; // ms, when Network Rail queued the report
};

type Row = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function variationText(status: string, mins: string) {
  const n = Math.abs(Number(mins)) || 0;
  if (status === "LATE") return `${n} min late`;
  if (status === "EARLY") return `${n} min early`;
  return status.toLowerCase();
}

// One Kafka message holds a JSON list of TRUST events (a lone object is accepted too). Updates
// `trains` in place. Types used: 0003 movement, 0002 cancellation, 0007 change of id.
export function applyMovements(trains: Map<string, NationalTrain>, payload: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return; // one bad message must not stop the feed
  }
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    const { header, body } = (item ?? {}) as { header?: Row; body?: Row };
    if (!header || !body) continue;
    const type = str(header.msg_type);
    const id = str(body.train_id);
    if (!id) continue;

    if (type === "0002") {
      trains.delete(id);
    } else if (type === "0007") {
      const train = trains.get(id);
      const revised = str(body.revised_train_id);
      if (train && revised) {
        trains.delete(id);
        trains.set(revised, { ...train, id: revised, headcode: revised.slice(2, 6) });
      }
    } else if (type === "0003") {
      if (str(body.train_terminated) === "true") {
        trains.delete(id);
        continue;
      }
      const reportedAt = Number(str(header.msg_queue_timestamp));
      const previous = trains.get(id);
      if (!reportedAt || (previous && previous.reportedAt > reportedAt)) continue;
      const run = str(body.next_report_run_time);
      trains.set(id, {
        id,
        headcode: id.slice(2, 6),
        event: str(body.event_type) === "ARRIVAL" ? "arrived" : "departed",
        stanox: str(body.loc_stanox),
        platform: str(body.platform),
        variation: variationText(str(body.variation_status), str(body.timetable_variation)),
        nextStanox: str(body.next_report_stanox),
        nextRunMins: run ? Number(run) : null,
        reportedAt,
      });
    }
  }
}

export function dropStale(trains: Map<string, NationalTrain>, now: number, maxAgeMs: number): void {
  for (const [id, train] of trains) if (now - train.reportedAt > maxAgeMs) trains.delete(id);
}

const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s(\-/&.])([a-z])/g, (_, a, b) => a + b.toUpperCase());

// CORPUS is Network Rail's location list. Several entries can share one location number; the
// station (the one with a three-letter code) wins over sidings and junctions.
export function parseCorpus(xml: string): Map<string, Place> {
  const places = new Map<string, Place>();
  const field = (item: string, name: string) =>
    unescapeXml(item.match(new RegExp(`<(?:\\w+:)?${name}>([^<]*)<`))?.[1] ?? "").trim();
  for (const item of xml.split(/<\/(?:\w+:)?TSDBDataItem>/)) {
    const stanox = field(item, "NLCStanoxCode");
    const name = field(item, "NLCDescription");
    if (!stanox || !name) continue;
    const crs = field(item, "NLCCrsCode");
    const known = places.get(stanox);
    if (!known || (!known.crs && crs)) places.set(stanox, { name: titleCase(name), crs });
  }
  return places;
}

export function formatNationalTrains(
  trains: NationalTrain[],
  places: Map<string, Place>,
  now: number,
): string {
  const where = (stanox: string) => places.get(stanox)?.name ?? `location ${stanox}`;
  const lines = [...trains]
    .sort((a, b) => b.reportedAt - a.reportedAt)
    .map((t) =>
      [
        `  ${t.headcode}`,
        `${t.event} ${where(t.stanox)}${t.platform ? ` platform ${t.platform}` : ""}`,
        t.variation,
        t.nextStanox && `next ${where(t.nextStanox)}${t.nextRunMins ? ` (${t.nextRunMins} min)` : ""}`,
        `${Math.max(0, Math.round((now - t.reportedAt) / 1000))}s ago`,
      ]
        .filter(Boolean)
        .join(" | "),
    );
  return [
    `[national rail] ${trains.length} trains reported. Contains public sector information licensed under the Open Government Licence v3.0 (Network Rail).`,
    ...lines,
  ].join("\n");
}
