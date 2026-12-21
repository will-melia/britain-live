# Britain Live

**Britain on one live 3D map:** planes, ships, trains, weather, rivers and flood warnings.

![Tower Bridge and the Thames in 3D](docs/screenshots/tower-bridge.jpg)

| | |
|---|---|
| ![Southampton docks with a ship's detail card](docs/screenshots/ship-card.jpg) | ![Rain radar and cloud over Britain and Ireland](docs/screenshots/weather.jpg) |
| **Ships.** Click one for its name, size and destination. | **Weather.** Met Office rain radar and forecast cloud. |
| ![Planes and ships across the whole of Britain](docs/screenshots/britain.jpg) | ![Westminster at night](docs/screenshots/london-night.jpg) |
| **The whole country** at once. | **Day and night** follow the real position of the sun. |

![Central Edinburgh in 3D](docs/screenshots/edinburgh.jpg)

Screenshots taken on 21 December 2026, with the control panels hidden. Each carries the credits for the data shown; see [Licence](#licence).

## What is real and what is not

| On the map | What you are seeing |
|---|---|
| Planes, ships | Reported positions, refreshed on a timer |
| Trains | Estimated between stations from arrival predictions and movement reports, not GPS |
| Rain radar, river levels, flood warnings | Published measurements and warnings |
| City weather, fog, cloud | Weather model figures, not measurements |
| Cars, buses, trams on roads, people | **Simulated.** Shaped by real road disruptions and typical speeds, but not real vehicles or people |

Nothing here is safe for navigation, travel or flood decisions. River and flood data covers England only and is not an official warning service: use [GOV.UK flood warnings](https://check-for-flooding.service.gov.uk).

Not built yet: the power grid layer, the event ticker and the AI summaries.

## How it works

A Next.js app with a MapLibre map and three.js models. The server fetches each feed on a fixed schedule and every visitor reads the same cache, so **upstream calls do not grow with visitor numbers**.

## Run it

You need Node.js 22.18 or newer.

```sh
npm install
cp .env.example .env.local   # then add your own keys
npm run dev                  # http://localhost:3000
```

The map, weather, rivers and rain radar need no key. [.env.example](.env.example) explains the keys for planes, ships, London transport and National Rail. You register for your own, and each provider's terms apply to you.

```sh
npm test
npm run build
```

## Data sources

| Layer | Source | Licence |
|---|---|---|
| Planes | [adsb.lol](https://adsb.lol) | ODbL 1.0 |
| Ships | [Open Waters AIS](https://openwaters.io/ais/), [AISHub](https://www.aishub.net), BarentsWatch | Per source; non-commercial use |
| Weather | [Open-Meteo](https://open-meteo.com) | CC BY 4.0; free API is non-commercial |
| Rain radar, fog, cloud | Met Office open data | CC BY-SA 4.0 |
| Rivers and floods | Environment Agency | OGL v3.0 |
| London trains, bus routes, road disruptions | Powered by TfL Open Data | OGL v2.0 with TfL amendments |
| National Rail trains | Network Rail, NaPTAN | OGL v3.0; UK use only |
| Map and terrain | [OpenFreeMap](https://openfreemap.org), [OpenStreetMap](https://www.openstreetmap.org/copyright), [Mapterhorn](https://mapterhorn.com/attribution) | ODbL 1.0 and open terrain licences |

Exact credit wording and every other source and 3D model are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

The source code is [MIT](LICENSE).

The MIT licence **does not cover** the data, the 3D models in `public/models/`, the bundled data files in `src/data/` and `public/ocean-depth.png`, or the screenshots. Those stay under their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Several feeds are free for non-commercial use only, so check them before you run this with adverts, payments or paid features.

Britain Live is not affiliated with, or endorsed by, any organisation named here.
