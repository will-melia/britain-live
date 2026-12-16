# 3D train models: handoff (2026-12-16)

State: models are made, **not on the map yet**. They are on branch `t3/free-train-model-options`
(local only, not pushed, not merged). In a new worktree, start from that branch.

## What exists
- `public/models/trains/{bullet,city,square,double}.glb`: four carriages joined, a cab at each end.
- `scripts/build-trains.py`: rebuilds them from the Kenney Train Kit.
- Licence: CC0, added to `THIRD_PARTY_NOTICES.md`.

## Suggested mapping (the user has not approved it yet)
| Trains | Model |
|---|---|
| Intercity | `bullet` |
| Elizabeth line and commuter | `city` |
| Overground | `square` |
| Trams | Kenney's single `train-tram-modern` (not in the repo yet) |
| Underground | keeps its icon, no model (the user's choice) |

Leave out `double`: Britain has no double-deck trains.

## What the user asked for
Free 3D models, electric trains of different kinds, whole trains with their carriages.

## Notes for the next step
- National trains only show in the browser console so far.
- `src/components/aircraftModels.ts` shows how the plane models are loaded.
- Kenney Train Kit: https://kenney.nl/assets/train-kit (zip used: https://opengameart.org/content/train-kit).
- Other option considered: single models from https://poly.pizza/search/train (mostly CC BY 3.0).
