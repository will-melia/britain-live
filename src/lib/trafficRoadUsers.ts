// The extra road users beside the cars: cyclists and emergency vehicles (which are simulated as vehicles by
// trafficSim.ts, so this file holds only what makes them different and when they appear), plus the one link
// pedestrians have into the car simulation (CrossingSource). Pedestrians themselves live in trafficPedestrians.ts
// and trams in trafficTrams.ts. Pure code: no map, no browser.

import type { Car, VehicleSpec } from "./trafficSim.ts";

export type ExtraKind = "cyclist" | "ambulance" | "police" | "fire";
export const EXTRA_KINDS: readonly ExtraKind[] = ["cyclist", "ambulance", "police", "fire"];
export const EMERGENCY_KINDS: readonly ExtraKind[] = ["ambulance", "police", "fire"];
export const isEmergency = (kind: string): boolean => kind === "ambulance" || kind === "police" || kind === "fire";

// Never more than this many emergency vehicles at once, so there are a few at most in view.
export const MAX_EMERGENCY = 3;

// Settings as for VEHICLES in trafficSim.ts. A cyclist rides at 4 to 7 m/s whatever the road (vmax is the road
// speed it will not go above, and the speed factor then spreads it), is narrow, and hugs the kerb (laneOffset).
// Emergency drivers go faster than anyone else, and brake harder.
export const EXTRA_VEHICLES: Record<ExtraKind, VehicleSpec> = {
  cyclist: { length: 1.8, width: 0.6, height: 1.8, lenVar: [0.97, 1.05], speed: [0.72, 1.25], accel: 0.9, decel: 2, hardBrake: 5, headway: 1, minGap: 1.5, vmax: 5.6 },
  ambulance: { length: 5.9, width: 2.1, height: 2.7, lenVar: [0.97, 1.05], speed: [1.15, 1.35], accel: 2, decel: 3, hardBrake: 8, headway: 0.9, minGap: 2 },
  police: { length: 4.8, width: 1.9, height: 1.55, lenVar: [0.97, 1.05], speed: [1.2, 1.4], accel: 2.6, decel: 3, hardBrake: 9, headway: 0.9, minGap: 2 },
  fire: { length: 9.4, width: 2.5, height: 3.3, lenVar: [0.97, 1.03], speed: [1.05, 1.25], accel: 1.4, decel: 2.4, hardBrake: 7, headway: 1.1, minGap: 2.5 },
};

// The share of new vehicles that are cyclists on each road class. None on motorways and trunk roads, and a
// road class not listed (anything else) gets none either.
const CYCLIST_SHARE: Record<string, number> = { primary: 0.03, secondary: 0.05, tertiary: 0.07, minor: 0.08, service: 0.03 };
// And the share that are emergency vehicles: rare everywhere, and none on service roads.
const EMERGENCY_SHARE: Record<string, number> = { motorway: 0.005, trunk: 0.006, primary: 0.006, secondary: 0.006, tertiary: 0.004, minor: 0.002 };
// Of those, which kind: ambulances most, then police, then fire engines.
const EMERGENCY_MIX: [ExtraKind, number][] = [["ambulance", 0.4], ["police", 0.4], ["fire", 0.2]];

export const cyclistShare = (cls: string) => CYCLIST_SHARE[cls] ?? 0;
export const emergencyShare = (cls: string) => EMERGENCY_SHARE[cls] ?? 0;
// The share of new vehicles on this road class that are one of the extra kinds.
export const extraShare = (cls: string) => cyclistShare(cls) + emergencyShare(cls);

// Which extra kind, given u in [0, 1) spread over the extra share of this class. Null if the class has none.
export function pickExtra(cls: string, u: number): ExtraKind | null {
  const cyc = cyclistShare(cls);
  const total = cyc + emergencyShare(cls);
  if (total <= 0) return null;
  let pick = u * total;
  if (pick < cyc) return "cyclist";
  pick -= cyc;
  const em = emergencyShare(cls);
  for (const [kind, w] of EMERGENCY_MIX) {
    pick -= w * em;
    if (pick < 0) return kind;
  }
  return "police";
}

// Where cars must stop for a pedestrian on a crossing. The car simulation asks it for each car, every step:
// how far (bumper to the crossing, metres) is the nearest crossing in use ahead of this car on its road, or
// on the road it turns onto next? Infinity if none: it must never be negative or NaN.
export type CrossingSource = { gapFor(car: Car): number };

// A pedestrian crossing a road at s metres along it holds this much of the road (half its length along it, m).
export const CROSSING_HALF_M = 1.6;
