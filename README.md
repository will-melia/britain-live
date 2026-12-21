# Britain Live

A live digital twin of Britain on one map (planes, weather, power grid, rivers) with an AI layer that spots anomalies and explains them with citations to the data.

> Status: early build. The UK map, planes, weather, weather maps, and rivers and flood warnings (England, beta, not safety-critical) work. Grid, ticker and AI brief are not built yet.

## Design rule

**Upstream call count does not grow with visitor count.** Collectors poll each feed on a licence-safe schedule, and every visitor reads the same cache.

## Data feeds and licences

Licences checked 2026-12-15. This is not legal advice; recheck before charging money, running ads, or scaling. Full text and attribution per feed: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The public version is the `/licences` page of the site. The site must stay free of adverts, payments and paid features while it uses free, non-commercial feeds (Open-Meteo free API, Open Waters personal tier, AISHub).

| Layer | Source | Licence | Poll |
|---|---|---|---|
| Planes | adsb.lol | ODbL 1.0 | cache 6 min on the anonymous key |
| Weather | Open-Meteo | CC BY 4.0 (free API is non-commercial) | 15 min |
| Grid carbon | Carbon Intensity API / NESO | CC BY 4.0 | 30 min |
| Grid generation, demand | Elexon BMRS | BMRS licence | 30 min |
| Rivers, floods (England) | Environment Agency | OGL v3.0 | 15 min |
| London trains (trains on the map, estimated between stations, 3D close in except the Underground; console log) | TfL Unified API | OGL v2.0 with TfL amendments | 60 s cache while the page is open; line routes once a day |
| Simulated traffic shaped by real data (slowed or shut roads, measured speeds and flows) | TfL road disruptions; National Highways WebTRIS | OGL v2.0 with TfL amendments; OGL v3.0 | TfL 60 s cache; WebTRIS once a week (paused feed, data to June 2026) |
| London bus routes the simulated buses follow (positions are simulated, not live) | TfL Unified API | OGL v2.0 with TfL amendments | About 545 calls spread over an hour, saved, once a month |
| Rain radar, fog, cloud | Met Office open data (radar composite, UKV 2 km model) | CC BY-SA 4.0 | radar 5 min check, model hourly |
| National Rail trains (moving along the track, estimated between stations: arrows far out, 3D trains close in; Great Britain) | Network Rail Train Movements and CORPUS; station positions from NaPTAN (bundled, rebuild with `node scripts/build-stations.mjs`) | OGL v3.0; CORPUS has its own data sharing agreement. UK use only | Live stream, one connection per server |
| Train and tram track geometry (bundled, rebuild with `node scripts/build-rail.mjs`) | OpenStreetMap | ODbL 1.0 | build-time only |
| Ships | Open Waters AIS (AISHub, BarentsWatch, volunteer receivers) | Per source; free for non-commercial use with a free personal token | 60 s cache, 1 call a minute |
| Map | OpenFreeMap, OpenStreetMap | ODbL 1.0 | browser loads tiles |

## Local setup

```
npm install
npm run dev
# open http://localhost:3000
```

Keys go in `.env.local` (see `.env.example`): `ADSB_API_KEY`, `OPEN_WATERS_TOKEN`, `TFL_APP_KEY`, `FEED_CONTACT`.

The map style URL is set by `NEXT_PUBLIC_MAP_STYLE_URL` and defaults to OpenFreeMap, so the tile provider can be swapped or self-hosted.

## Roadmap

Planes, weather, grid, rivers, event ticker, hourly AI brief with a number validator, history charts, health page. Phase 2: trains, earthquakes. Ships only with a licensed AIS source.

## Attributions

Map: OpenFreeMap, OpenMapTiles, data from OpenStreetMap contributors (ODbL).
