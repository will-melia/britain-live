// What kind of aircraft an ADS-B record describes. No imports, so tests can load it.

// ICAO type codes of helicopters and aircraft commonly seen over the UK. A short bundled list,
// not every type: anything missing just shows its code.
const HELICOPTERS: Record<string, string> = {
  R22: "Robinson R22", R44: "Robinson R44", R66: "Robinson R66", G2CA: "Guimbal Cabri G2", H269: "Schweizer 300",
  EC20: "Airbus H120", EC30: "Airbus H130", EC35: "Airbus H135", EC45: "Airbus H145", EC55: "Airbus H155",
  EC75: "Airbus H175", EC25: "Airbus H225", AS32: "Airbus Super Puma", AS50: "Airbus H125", AS55: "Airbus AS355",
  AS65: "Airbus Dauphin", GAZL: "Gazelle", PUMA: "Puma", LYNX: "Lynx", A109: "Leonardo AW109",
  A119: "Leonardo AW119", A139: "Leonardo AW139", A149: "Leonardo AW149", A169: "Leonardo AW169",
  A189: "Leonardo AW189", EH10: "Leonardo AW101 Merlin", B06: "Bell 206", B212: "Bell 212", B407: "Bell 407",
  B412: "Bell 412", B429: "Bell 429", B505: "Bell 505", S76: "Sikorsky S-76", S92: "Sikorsky S-92",
  H60: "Sikorsky Black Hawk", H47: "Boeing Chinook", H64: "Boeing Apache", EXPL: "MD Explorer",
  NH90: "NH90", AS3B: "Airbus Super Puma L2", H160: "Airbus H160", BK17: "MBB BK117", S61: "Sikorsky S-61",
  S70: "Sikorsky S-70", UH1: "Bell UH-1", CABR: "Guimbal Cabri G2", MM16: "Magni M16 gyroplane",
};

const AEROPLANES: Record<string, string> = {
  A19N: "Airbus A319neo", A20N: "Airbus A320neo", A21N: "Airbus A321neo", A319: "Airbus A319",
  A320: "Airbus A320", A321: "Airbus A321", A332: "Airbus A330-200", A333: "Airbus A330-300",
  A339: "Airbus A330-900", A359: "Airbus A350-900", A35K: "Airbus A350-1000", A388: "Airbus A380",
  A400: "Airbus A400M", BCS1: "Airbus A220-100", BCS3: "Airbus A220-300", B737: "Boeing 737-700",
  B738: "Boeing 737-800", B38M: "Boeing 737 MAX 8", B39M: "Boeing 737 MAX 9", B752: "Boeing 757-200",
  B763: "Boeing 767-300", B772: "Boeing 777-200", B77W: "Boeing 777-300ER", B788: "Boeing 787-8",
  B789: "Boeing 787-9", B78X: "Boeing 787-10", B744: "Boeing 747-400", B748: "Boeing 747-8",
  C17: "Boeing C-17", AT76: "ATR 72-600", DH8D: "Dash 8 Q400", E145: "Embraer 145", E170: "Embraer 170",
  E190: "Embraer 190", E195: "Embraer 195", E295: "Embraer 195-E2", CRJ9: "Bombardier CRJ900",
  C172: "Cessna 172", C152: "Cessna 152", C208: "Cessna Caravan", PA28: "Piper PA-28", SR22: "Cirrus SR22",
  BE20: "Beechcraft King Air", PC12: "Pilatus PC-12", EUFI: "Eurofighter Typhoon", F35: "Lockheed F-35",
};

export function isHelicopter(category: string | null | undefined, type: string | null): boolean {
  return category === "A7" || (type !== null && type in HELICOPTERS);
}

export function typeName(type: string | null): string | null {
  return type === null ? null : (HELICOPTERS[type] ?? AEROPLANES[type] ?? null);
}

// Where an aircraft is registered, from the start of its registration (G-ABCD is British).
const REGISTRATION_PREFIXES: Record<string, string> = {
  G: "GB", M: "IM", "2": "GG", EI: "IE", F: "FR", D: "DE", PH: "NL", OO: "BE", EC: "ES", CS: "PT", I: "IT",
  HB: "CH", OE: "AT", LN: "NO", SE: "SE", OY: "DK", OH: "FI", TF: "IS", SP: "PL", "9H": "MT", LZ: "BG",
  YR: "RO", HA: "HU", OK: "CZ", TC: "TR", A6: "AE", A7: "QA", "4X": "IL", SU: "EG", CN: "MA", C: "CA",
  VH: "AU", ZK: "NZ", VT: "IN", "9V": "SG", JA: "JP", HL: "KR", B: "CN", ET: "ET",
};

export function registrationCountry(registration: string | null): string {
  if (!registration) return "";
  if (/^N\d/.test(registration)) return "US";
  const dash = registration.indexOf("-");
  return dash > 0 ? (REGISTRATION_PREFIXES[registration.slice(0, dash)] ?? "") : "";
}

const EMERGENCY: Record<string, string> = { "7500": "Hijack code 7500", "7600": "Radio failure (7600)", "7700": "Emergency (7700)" };

export const emergencyFromSquawk = (squawk: string | null | undefined) => (squawk ? (EMERGENCY[squawk] ?? null) : null);
