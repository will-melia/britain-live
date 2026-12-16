# 3D train models

Every overland train is drawn in 3D from zoom 10. Further out it is the flat icon or arrow.

| Trains | Model |
|---|---|
| National Rail, headcode class 1 (express passenger) | `bullet` |
| National Rail, other passenger, and the Elizabeth line | `city` |
| London Overground | `square` |
| National Rail freight and empty or engineering | `square`, tinted like their arrows |
| London Trams | `tram` |
| London Underground | no model, keeps its icon |

- Files: `public/models/trains/`, rebuilt by `scripts/build-trains.py` from the Kenney Train Kit
  (CC0, https://kenney.nl/assets/train-kit, zip used: https://opengameart.org/content/train-kit).
- `src/lib/trainModels.ts` picks the model and places each carriage on the track.
- `src/components/trainModelLayer.ts` draws them, over buildings, so trains under station roofs show.
- A train with no known stretch of track has no direction, so it stays a dot.
- No double-deck model: Britain has no double-deck trains.
