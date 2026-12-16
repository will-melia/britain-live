// Where to draw each London train. TfL sends no coordinates: only the stations still ahead and,
// on the Underground, a sentence like "Between Balham and Clapham South". A train is drawn at the
// station it is at, or the one it last left. No imports but types, so node --test can load it.
import type { Train } from "./trainsParse";

export type LineRoute = {
  stops: Record<string, { name: string; lat: number; lon: number }>;
  routes: string[][]; // station ids in calling order, one list per direction and branch
};

export type PlacedTrain = {
  key: string;
  lineId: string;
  line: string;
  mode: string;
  id: string;
  atStation: boolean;
  previous: string | null; // station names
  current: string | null; // null between stations
  next: string | null; // null when it goes no further
  previousId: string | null; // TfL station ids, for finding the track between them
  currentId: string | null;
  nextId: string | null;
  afterNextId: string | null;
  placedAt: "current" | "previous" | "next";
  lat: number;
  lon: number;
  platform: string;
  destination: string;
  location: string;
  dueSec: number; // seconds until the next prediction
};

const AT_STATION_MS = 30_000; // without TfL's own words, due this soon counts as there
const NOT_RUNNING_MS = 15 * 60_000; // further off than this and it has probably not set out
const STOPPED_MS = 30_000; // this long after it was due at a station, it has left again

export const stationName = (name: string) =>
  name.replace(/ (Underground|Rail|DLR) Station$| Tram Stop$/, "").replace(/ \(London\)$/, "");

const normalise = (name: string) =>
  stationName(name)
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "");

// The station before `id` on the way to `after`. Where lines merge there are two answers: then
// only what we saw earlier (`seen`) can say, and otherwise it is not known.
function predecessor(route: LineRoute, id: string, after: string | undefined, seen: string | undefined) {
  const found = new Set<string>();
  for (const r of route.routes)
    r.forEach((stop, i) => {
      // TfL's route lists can name stations it sends no details for: those cannot be drawn.
      if (stop === id && i > 0 && route.stops[r[i - 1]] && (!after || r.indexOf(after, i + 1) > i)) found.add(r[i - 1]);
    });
  if (seen && seen !== id && route.stops[seen] && (found.has(seen) || found.size === 0)) return seen;
  return found.size === 1 ? [...found][0] : undefined;
}

export function placeTrain(
  train: Train,
  lineId: string,
  route: LineRoute,
  now: number,
  seen?: string, // the station this train was heading for before the one it is heading for now
): PlacedTrain | null {
  const known = train.stops.filter((s) => route.stops[s.id]);
  // What TfL sent can be a minute old. Where a due time has gone by and there is a station after
  // it, the train has got there, and TfL's words about where it was no longer hold.
  const ahead = known.findIndex((s) => s.at > now);
  const reached = ahead > 0 ? known[ahead - 1] : undefined;
  const upcoming = reached ? known.slice(ahead) : known;
  const first = upcoming[0];
  if (!first || first.at - now > NOT_RUNNING_MS) return null;
  // TfL gives a trip that has not started as due "now" at its first station and much later at
  // the second.
  const second = upcoming.find((s) => s.id !== first.id);
  if (second && second.at - now > NOT_RUNNING_MS) return null;

  const named = (text: string | undefined) => {
    if (!text) return undefined;
    const want = normalise(text.replace(/ Platform \w+$/, ""));
    return Object.keys(route.stops).find((id) => normalise(route.stops[id].name) === want);
  };

  const where = reached ? "" : train.location;
  let atId: string | undefined;
  let fromId: string | undefined;
  let toId: string | undefined;
  let between = false;
  const pair = where.match(/^Between (.+) and (.+)$/);
  const heading = where.match(/^(?:Approaching|Near) (.+)$/);
  const left = where.match(/^(?:Left|Departed|Leaving) (.+)$/);
  if (reached && now - reached.at <= STOPPED_MS) atId = reached.id;
  else if (reached) [between, fromId, toId] = [true, reached.id, first.id];
  else if (where === "At Platform") atId = first.id;
  else if (where.startsWith("At ")) atId = named(where.slice(3));
  else if (pair) [between, fromId, toId] = [true, named(pair[1]), named(pair[2])];
  else if (heading) [between, toId] = [true, named(heading[1])];
  else if (left) [between, fromId] = [true, named(left[1])];
  if (!atId && !between) {
    if (first.at - now <= AT_STATION_MS) atId = first.id;
    else between = true;
  }

  const nextId = toId ?? upcoming.find((s) => s.id !== (atId ?? fromId))?.id;
  // Where it goes after `nextId`: that is a later station than any it is at or has left.
  const afterNext = upcoming.find((s) => s.id !== nextId && s.id !== atId && s.id !== fromId)?.id;
  const previousId = atId
    ? predecessor(route, atId, nextId, seen)
    : (fromId ?? (nextId ? predecessor(route, nextId, afterNext, seen) : undefined));

  const placedId = atId ?? previousId ?? nextId;
  if (!placedId) return null;
  const name = (id: string | undefined) => (id ? stationName(route.stops[id].name) : null);
  return {
    key: `${lineId}|${train.id}`,
    lineId,
    line: train.line,
    mode: train.mode,
    id: train.id,
    atStation: Boolean(atId),
    previous: name(previousId),
    current: name(atId),
    next: name(nextId),
    previousId: previousId ?? null,
    currentId: atId ?? null,
    nextId: nextId ?? null,
    afterNextId: afterNext ?? null,
    placedAt: atId ? "current" : previousId ? "previous" : "next",
    lat: route.stops[placedId].lat,
    lon: route.stops[placedId].lon,
    // The platform number belongs to the station it has reached; the direction still holds.
    platform: reached ? train.platform.replace(/(\s*-\s*)?Platform \w+$/, "") : train.platform,
    destination: train.destination,
    location: where,
    dueSec: Math.max(0, Math.round((first.at - now) / 1000)),
  };
}
