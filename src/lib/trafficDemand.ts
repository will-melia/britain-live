// Time-of-day and day-of-week traffic demand, as a 0..1 multiplier on how many simulated cars the roads carry.
//
// Source: Department for Transport, Road Traffic Statistics, table TRA0307 "Traffic distribution by time of day
// and day of the week on all roads in Great Britain" (Department for Transport automatic traffic counters,
// Open Government Licence). Each value is an index: the average flow in that hour on that weekday, relative to
// the average hourly flow over the whole year (= 100). Below is the mean of the 2022, 2023, 2024 and 2025
// editions (the May 2026 release), rounded to whole numbers. Bank holidays are not modelled.

// DEMAND_INDEX[day][hour]: day 0 = Monday ... 6 = Sunday; hour = the hour starting at that UK clock hour.
// prettier-ignore
export const DEMAND_INDEX: readonly (readonly number[])[] = [
  /* Mon */ [12, 8, 6, 8, 14, 40, 89, 161, 181, 144, 144, 151, 155, 154, 163, 183, 198, 194, 141, 98, 69, 50, 34, 19],
  /* Tue */ [11, 7, 6, 8, 14, 40, 95, 175, 196, 150, 140, 144, 149, 150, 163, 187, 208, 207, 154, 105, 73, 54, 38, 21],
  /* Wed */ [12, 8, 7, 8, 13, 39, 94, 174, 196, 151, 141, 145, 152, 153, 166, 190, 210, 209, 157, 109, 76, 56, 40, 22],
  /* Thu */ [12, 8, 7, 8, 13, 39, 93, 171, 194, 152, 145, 150, 156, 157, 169, 193, 211, 210, 162, 115, 81, 60, 43, 25],
  /* Fri */ [14, 9, 7, 8, 14, 37, 84, 154, 179, 152, 157, 168, 179, 181, 192, 211, 212, 200, 161, 119, 83, 62, 49, 33],
  /* Sat */ [21, 13, 10, 9, 10, 20, 35, 61, 100, 139, 169, 184, 187, 178, 167, 158, 154, 147, 124, 96, 71, 56, 47, 36],
  /* Sun */ [24, 14, 10, 8, 8, 14, 23, 38, 60, 102, 142, 165, 176, 169, 161, 156, 151, 133, 114, 93, 71, 50, 34, 21],
];

/** Demand never falls below this share of the busiest hour: a few cars, vans and lorries are always about. */
export const DEMAND_FLOOR = 0.1;

const PEAK_INDEX = Math.max(...DEMAND_INDEX.flat());

// The week as one ring of 168 hourly values (Monday 00:00 first), each at the middle of its hour.
const RING = DEMAND_INDEX.flat();
const SLOPES = ringSlopes(RING);

// Monotone cubic (Fritsch-Carlson) slopes: smooth, and never overshoots between two hours.
function ringSlopes(y: readonly number[]): number[] {
  const n = y.length;
  const delta = y.map((v, i) => y[(i + 1) % n] - v);
  const m = y.map((_, i) => {
    const a = delta[(i + n - 1) % n];
    const b = delta[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return m;
}

/** The demand index (TRA0307 scale, 100 = the year's average hour) at a position in the week, in hours since Monday 00:00. */
export function indexAtWeekHour(weekHour: number): number {
  const n = RING.length;
  const p = (((weekHour - 0.5) % n) + n) % n; // hour values sit at half-past
  const i = Math.floor(p);
  const t = p - i;
  const j = (i + 1) % n;
  const t2 = t * t;
  const t3 = t2 * t;
  const v =
    (2 * t3 - 3 * t2 + 1) * RING[i] + (t3 - 2 * t2 + t) * SLOPES[i] + (-2 * t3 + 3 * t2) * RING[j] + (t3 - t2) * SLOPES[j];
  return Math.max(0, v);
}

/** Demand 0..1 at a position in the week (hours since Monday 00:00): the busiest hour of the week is 1. */
export function demandAtWeekHour(weekHour: number): number {
  return DEMAND_FLOOR + (1 - DEMAND_FLOOR) * Math.min(1, indexAtWeekHour(weekHour) / PEAK_INDEX);
}

const londonParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Hours since Monday 00:00 on the UK wall clock (Europe/London, so BST/GMT is handled) at a moment in time. */
export function ukWeekHour(ms: number): number {
  let day = 0;
  let h = 0;
  let m = 0;
  let s = 0;
  for (const p of londonParts.formatToParts(ms)) {
    if (p.type === "weekday") day = Math.max(0, DAYS.indexOf(p.value));
    else if (p.type === "hour") h = Number(p.value) % 24;
    else if (p.type === "minute") m = Number(p.value);
    else if (p.type === "second") s = Number(p.value);
  }
  return day * 24 + h + m / 60 + s / 3600;
}

/** How busy the roads are at a moment in time, 0.1 (small hours) to 1 (weekday rush hour). */
export function trafficDemand(ms: number): number {
  return demandAtWeekHour(ukWeekHour(ms));
}
