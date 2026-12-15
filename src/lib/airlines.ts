// Airline names by ICAO 3-letter code, taken from the start of a flight callsign (BAW239 -> British Airways).
// A small bundled table of carriers common over the UK and Ireland; no network call, no third-party data.
// Callsigns that don't match (private, military, cargo we haven't listed) simply show no airline.
const AIRLINES: Record<string, string> = {
  BAW: "British Airways", SHT: "British Airways Shuttle", CFE: "BA CityFlyer", EZY: "easyJet", EJU: "easyJet Europe",
  EZS: "easyJet Switzerland", RYR: "Ryanair", RUK: "Ryanair UK", RYS: "Ryanair Sun", EIN: "Aer Lingus",
  EXS: "Jet2", TOM: "TUI Airways", TUI: "TUI", VIR: "Virgin Atlantic", LOG: "Loganair", EFW: "Eastern Airways",
  BEE: "Flybe", SAS: "SAS", NAX: "Norwegian", NSZ: "Norwegian", NOZ: "Norwegian", KLM: "KLM", AFR: "Air France",
  DLH: "Lufthansa", CLH: "Lufthansa CityLine", EWG: "Eurowings", BCS: "European Air Transport", IBE: "Iberia",
  IBS: "Iberia Express", VLG: "Vueling", AEA: "Air Europa", TAP: "TAP Air Portugal", AZA: "ITA Airways",
  SWR: "Swiss", EDW: "Edelweiss", AUA: "Austrian", BEL: "Brussels Airlines", FIN: "Finnair", ICE: "Icelandair",
  WZZ: "Wizz Air", WUK: "Wizz Air UK", TVF: "Transavia France", TRA: "Transavia", TAR: "Tunisair", THY: "Turkish Airlines",
  PGT: "Pegasus", UAE: "Emirates", QTR: "Qatar Airways", ETD: "Etihad", SVA: "Saudia", MSR: "EgyptAir",
  RAM: "Royal Air Maroc", DAL: "Delta", AAL: "American Airlines", UAL: "United", ACA: "Air Canada", WJA: "WestJet",
  JBU: "JetBlue", ASA: "Alaska Airlines", SWA: "Southwest", AIC: "Air India", SIA: "Singapore Airlines",
  CPA: "Cathay Pacific", ANA: "ANA", JAL: "Japan Airlines", KAL: "Korean Air", QFA: "Qantas", ETH: "Ethiopian",
  UPS: "UPS Airlines", FDX: "FedEx", DHK: "DHL Air UK", DHL: "DHL", BOX: "AeroLogic", GEC: "Lufthansa Cargo",
  CLX: "Cargolux", TAY: "TNT Airways", ABR: "ASL Airlines", ELY: "El Al", LOT: "LOT Polish", CSA: "Czech Airlines",
  SKW: "SkyWest", AWC: "Titan Airways", NJE: "NetJets Europe",
};

export function airlineFromCallsign(callsign: string | null): string | null {
  const m = callsign?.match(/^([A-Z]{3})\d/);
  return m ? (AIRLINES[m[1]] ?? null) : null;
}
