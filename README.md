# Britain Live

**A live 3D map of Britain.** Real planes and ships, drawn as 3D models where they are now. Click one to see its flight or voyage. Trains, weather, rivers and simulated street traffic share the same map.

Next.js · TypeScript · MapLibre GL · three.js

## A live flight

[![An easyJet A319 descending into Birmingham Airport with its detail card open](docs/video/flight.gif)](docs/video/flight.mp4)

A real flight on approach, followed by the camera. [Watch in full quality](docs/video/flight.mp4).

| | |
|---|---|
| ![A British Airways A320 over rooftops with its card open](docs/screenshots/plane-buildings.jpg) | ![A Lufthansa A320neo over a town with its card open](docs/screenshots/plane-town.jpg) |

## Ships

| | |
|---|---|
| ![The cruise ship Ventura in Southampton with its card open](docs/screenshots/ship-southampton.jpg) | ![A P&O ferry at Dover with its card open](docs/screenshots/ship-dover.jpg) |

## Street traffic

[![Simulated traffic moving around Parliament Square](docs/video/traffic.gif)](docs/video/traffic.mp4)

Buses, cars, lorries and people around Parliament Square, stopping at signals and giving way. This traffic is **simulated**, shaped by real road disruptions and typical speeds. [Watch in full quality](docs/video/traffic.mp4).

## Zoomed out

| | |
|---|---|
| ![Planes and ships over southern England](docs/screenshots/wide-south.jpg) | ![Shipping in the Dover Strait](docs/screenshots/wide-channel.jpg) |
| ![London's trains in their line colours](docs/screenshots/wide-london.jpg) | ![Scotland's terrain](docs/screenshots/wide-scotland.jpg) |

## Cities and weather

| | |
|---|---|
| ![Tower Bridge and the Thames in 3D](docs/screenshots/tower-bridge.jpg) | ![Rain radar and cloud over Britain and Ireland](docs/screenshots/weather.jpg) |

Captured from the running app on 21 December 2026 with the control panels hidden. In the close-ups the camera follows the vehicle and the card is moved slightly clear of it. Each picture carries its data credits.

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

The MIT licence **does not cover** the data, the 3D models in `public/models/`, the bundled data files in `src/data/` and `public/ocean-depth.png`, or the screenshots and videos. Those stay under their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Several feeds are free for non-commercial use only, so check them before you run this with adverts, payments or paid features.

Britain Live is not affiliated with, or endorsed by, any organisation named here.
