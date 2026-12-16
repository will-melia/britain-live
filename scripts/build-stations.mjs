// Rebuilds src/data/rail-stations.json: where every rail station in Great Britain is, keyed by
// TIPLOC (the location code Network Rail's CORPUS list also carries). Source: NaPTAN, Department
// for Transport, OGL v3.0. Run by hand: node scripts/build-stations.mjs
import { writeFileSync } from "node:fs";

const URL = "https://naptan.api.dft.gov.uk/v1/access-nodes?dataFormat=csv&atcoAreaCodes=910"; // 910: rail

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') value += c;
      else if (text[i + 1] === '"') value += text[++i];
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") [value] = ["", row.push(value)];
    else if (c === "\n") {
      row.push(value.replace(/\r$/, ""));
      rows.push(row);
      [row, value] = [[], ""];
    } else value += c;
  }
  return rows;
}

const res = await fetch(URL);
if (!res.ok) throw new Error(`NaPTAN returned ${res.status}`);
const [header, ...rows] = parseCsv((await res.text()).replace(/^﻿/, ""));
const col = (name) => header.indexOf(name);
const [code, name, lat, lon, type, status] = ["ATCOCode", "CommonName", "Latitude", "Longitude", "StopType", "Status"].map(col);

const stations = {};
for (const r of rows) {
  if (r[type] !== "RLY" || r[status] !== "active" || !r[code]?.startsWith("9100") || !Number(r[lat])) continue;
  stations[r[code].slice(4)] = [
    Math.round(Number(r[lat]) * 1e5) / 1e5,
    Math.round(Number(r[lon]) * 1e5) / 1e5,
    r[name].replace(/ (Rail|Railway) Station$/, ""),
  ];
}
const sorted = Object.fromEntries(Object.entries(stations).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(new globalThis.URL("../src/data/rail-stations.json", import.meta.url), `${JSON.stringify(sorted)}\n`);
console.log(`${Object.keys(sorted).length} stations`);
