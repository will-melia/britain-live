# Third-party notices

Licences checked 2026-12-15. One row is added per feed as its layer is built.

| Feed | Licence | Required attribution | Poll | Commercial use |
|---|---|---|---|---|
| OpenFreeMap / OpenMapTiles / OpenStreetMap | ODbL 1.0 | OpenFreeMap, OpenMapTiles, data from OpenStreetMap contributors | tiles load in the browser | Yes per OpenFreeMap FAQ; no SLA |
| OpenStreetMap rail, Underground and light rail geometry (bundled file `src/data/rail-network.json.gz`, built by `scripts/build-rail.mjs` through the Overpass API) | ODbL 1.0; the file is a derived database, offered under ODbL | © OpenStreetMap contributors (on the map attribution) | built by hand, no runtime calls | Yes with attribution and share-alike |
| MapLibre GL JS | BSD-3-Clause | Keep the map attribution control | n/a | Yes |
| Met Office open data on AWS (UK radar composite, UKV 2 km model: fog and cloud) | CC BY-SA 4.0 | Met Office data © Crown copyright, CC BY-SA 4.0. Reprojected and coloured for this map (changes made). Shown next to the layers with a licence link. The rendered pictures are offered under CC BY-SA 4.0 too. | radar every 5 min check, model hourly | Yes with attribution and share-alike; free, unsupported, no SLA |
| GeoNames (UK place search, bundled file, no runtime calls) | CC BY 4.0 | Place names from GeoNames, geonames.org, CC BY 4.0 | build-time only | Yes with attribution |
| Airliner 3D model (public/models/airliner.glb, from Poly Pizza) | CC BY 3.0 (to confirm on the model page before release) | "Airplane" by Google, via Poly Pizza (poly.pizza/m/a3XrQkLNna9) | bundled file, no runtime calls | Yes with attribution |
| Open-Meteo (weather, 20 cities) | CC BY 4.0 data; free API is non-commercial | Weather data by Open-Meteo.com, CC BY 4.0, changes noted. | 15 min, one batched call | Only on a paid plan |

| Environment Agency real-time flood-monitoring API (river levels, flood warnings; England, beta) | OGL v3.0 | This uses Environment Agency flood and river level data from the real-time data API (Beta). | 15 min; station and area locations daily | Yes with attribution |

Pending: planes (provider under review), Carbon Intensity API, Elexon BMRS.
