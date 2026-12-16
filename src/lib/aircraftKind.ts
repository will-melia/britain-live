// Which 3D model an aircraft gets, from the feed's ICAO type code (`t`) and ADS-B emitter category.

export type AircraftKind =
  | "narrow"
  | "wide"
  | "turbo"
  | "bizjet"
  | "light"
  | "heli"
  | "fast"
  | "glider"
  | "balloon"
  | "drone"
  | "parachute"
  | "vehicle";

// The type code is more reliable than the category: many aircraft send a vague category or none.
const TYPES: Partial<Record<AircraftKind, string>> = {
  wide: `A306 A310 A332 A333 A337 A338 A339 A342 A343 A345 A346 A359 A35K A388 B742 B744 B748 B74S B762 B763 B764
    B772 B77L B773 B77W B778 B779 B788 B789 B78X MD11 DC10 IL96 C17 C5M K35R E3CF E3TF`,
  narrow: `A318 A319 A320 A321 A19N A20N A21N B37M B38M B39M B3XM B712 B722 B732 B733 B734 B735 B736 B737 B738 B739
    B752 B753 BCS1 BCS3 E135 E145 E170 E75L E75S E190 E195 E290 E295 CRJ2 CRJ7 CRJ9 CRJX RJ85 RJ1H SU95 P8`,
  turbo: `AT43 AT45 AT46 AT72 AT75 AT76 DH8A DH8B DH8C DH8D SF34 SB20 JS41 D328 E120 F50 DHC6 C30J C130 A400`,
  bizjet: `ASTR BE40 C25A C25B C25C C25M C500 C501 C510 C525 C550 C551 C55B C560 C56X C650 C680 C68A C700 C750 CL30
    CL35 CL60 E35L E50P E545 E550 E55P EA50 F2TH F900 FA10 FA20 FA50 FA7X FA8X G150 G280 GA5C GA6C GA7C GA8C GL5T
    GL7T GLEX GLF4 GLF5 GLF6 H25B H25C HA4T HDJT LJ35 LJ40 LJ45 LJ60 LJ75 PC24 PRM1 SF50`,
  light: `AA5 BE20 BE36 BE58 BE9L B350 BN2P C150 C152 C162 C172 C177 C182 C206 C208 C210 C337 C42 DA40 DA42 DA62
    DHC1 DR40 DV20 EV97 G115 HR20 M20P M20T P28A P28B P28R P28T P28U P46T P68 PA18 PA22 PA24 PA32 PA34 PA38 PA46
    PC12 PC9 PC21 RV4 RV6 RV7 RV8 RV9 S22T SIRA SR20 SR22 TBM7 TBM8 TBM9 TEX2`,
  heli: `A109 A119 A139 A149 A169 A189 AS32 AS3B AS50 AS55 AS65 B06 B407 B412 B429 BK17 CABR EC20 EC30 EC35 EC45
    EC55 EC75 EH10 EXPL G2CA H160 H269 H47 H60 H64 LYNX MM16 R22 R44 R66 S61 S70 S76 S92 UH1`,
  fast: `A10 ALPH EUFI F15 F16 F18 F18S F22 F35 HAWK L159 M2000 RFAL T38 TOR`,
  glider: `GLID`,
  balloon: `BALL SHIP`,
};

const BY_TYPE = new Map(
  Object.entries(TYPES).flatMap(([kind, codes]) => codes.split(/\s+/).map((c) => [c, kind as AircraftKind])),
);

// ADS-B emitter categories, for types not listed above.
const BY_CATEGORY: Record<string, AircraftKind> = {
  A1: "light",
  A2: "bizjet",
  A3: "narrow",
  A4: "narrow",
  A5: "wide",
  A6: "fast",
  A7: "heli",
  B1: "glider",
  B2: "balloon",
  B3: "parachute",
  B4: "glider",
  B6: "drone",
};

// null means a tower or other fixed object, which is not drawn.
export function aircraftKind(type: string | null | undefined, category: string | null | undefined): AircraftKind | null {
  if (type === "TWR" || category === "C3" || category === "C4" || category === "C5") return null;
  if (category === "C1" || category === "C2" || type === "SERV" || type === "GND") return "vehicle";
  return BY_TYPE.get(type ?? "") ?? BY_CATEGORY[category ?? ""] ?? "narrow";
}
