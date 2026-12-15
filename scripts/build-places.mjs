// Builds src/data/places.json (UK place search) from a GeoNames cities1000.txt dump.
// Usage: node scripts/build-places.mjs path/to/cities1000.txt
// GeoNames, CC BY 4.0, https://www.geonames.org. Search runs in the browser on this file,
// so no geocoding service is ever called per visitor.
import { readFileSync, writeFileSync } from "node:fs";

const REGION = { ENG: "England", SCT: "Scotland", WLS: "Wales", NIR: "Northern Ireland" };
const rows = readFileSync(process.argv[2], "utf8").split("\n");
const places = [];
for (const line of rows) {
  const c = line.split("\t");
  if (c[8] !== "GB") continue;
  const lat = Number(c[4]);
  const lon = Number(c[5]);
  const pop = Number(c[14]) || 0;
  // [name, lat, lon, region, population]
  places.push([c[1], Math.round(lat * 1e4) / 1e4, Math.round(lon * 1e4) / 1e4, REGION[c[10]] ?? "", pop]);
}
places.sort((a, b) => b[4] - a[4]);
writeFileSync("src/data/places.json", JSON.stringify(places));
console.log(`${places.length} places`);
