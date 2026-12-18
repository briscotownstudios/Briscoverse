# Terrain checks for the synthetic crossing (issue #2)

`tools/terrain-crossing.mjs` reads the shared crossing fixture plus `fixtures/terrain.json`, a synthetic terrain file. It reports:

- elevation and grades
- breakover at grade changes
- deck clearance over the water and deck bearing on each bank
- bank seams
- travel in both directions on foot and by vehicle

It first runs the shared `check-crossing.mjs` contract. Everything here is invented, and passing says nothing about the live game or real-world engineering safety.

```sh
node tools/terrain-crossing.mjs                                          # fixtures/terrain.json -> fixtures/crossing.json
node tools/terrain-crossing.mjs fixtures/crossing.json fixtures/terrain.json --json   # full report
node tools/terrain-crossing.mjs --svg /tmp/profile.svg                   # profile and plan view (generated; keep untracked)
node --test tools/terrain-crossing.test.mjs
```

Exit codes match the shared checker: 0 pass, 1 rejected geometry, 2 read or JSON error.

## Checks and limits

All limits live in `fixtures/terrain.json` under `limits`, in metres or as fractions.

| Check | Rule | Fixture result |
|---|---|---|
| Preserved elevations | Every `preserve` entry (the crest, other landmarks) keeps its approved height exactly | crest 0.84 m at x = 0 |
| Approach length | Each approach is at least rise ÷ min(`vehicleGrade`, `pedestrianGrade`, `gradeBreak` + span grade). If not, the finding says how far to lengthen it, never to lower the crest | 14 m needed, 28 m built, 14 m spare each side |
| Section grade | Each road section, rise over run | left 3%, span 0%, right −3% |
| Grade over one vehicle | Steepest rise over `vehicle.length` (5 m) anywhere on the road, at most `vehicleGrade` (8%) | 3% |
| Pedestrian grade | Steepest step-to-step grade on the walk, at most `pedestrianGrade` (1:12, 8.33%) | 3% |
| Grade break | Change of grade at each section join, at most `gradeBreak` (6%) | 3% at x = −8 and x = 8 |
| Breakover | A vehicle straddling a join rides `length × break / 4` off the surface, at most `groundClearance` (0.15 m) | 0.0375 m |
| Deck clearance | Deck soffit (road elevation at the water edges minus `deckDepth`) over `waterLevel`, at least `freeboard` (0.5 m) | 1.34 m |
| Deck bearing | Deck overhang onto each bank beyond the water edge, at least `deckBearing` (1 m) | 2 m each side |
| Bank seams | Each bank's top sits exactly on the water edge, at least `bankFreeboard` (0.3 m) above the water and no higher than the soffit | 0.7 m above water, 0.64 m below the soffit, both banks |
| Travel | Both routes sampled every 0.25 m in both directions: supported surface at the route's lateral envelope, span samples on the deck, no elevation steps beyond `step` (0.02 m) plus grade | 4 trips clean; climb and descent mirror (0.84 m each way) |

## Lengthen approaches, keep the crest

This follows the integration direction on #2: preserve approved elevations and lengthen approaches rather than lowering crests.

`requiredApproach(crossing, terrain, id)` gives the shortest approach for a section's rise. `lengthen(crossing, id, length)` extends an approach outward while keeping its inner end, the deck and the crest exactly in place.

The tests include a worked case: a crossing with the crest raised to 3 m.

| | Approaches | Grades | Result | Outer tie-ins |
|---|---|---|---|---|
| Before | 28 m each | ±10.71% | Fails, with findings to lengthen each approach to at least 50 m | x = −36 and x = 36 |
| After | 50 m each | ±6% | Passes; crest still 3 m | x = −58 and x = 58 |

Moving those outer tie-ins is the coordinate other teams need.

## Handoff for the environment and pedestrian teams

All values are synthetic metres from the fixture, shown in `--json` under `handoff`.

| Item | Value |
|---|---|
| Approach start and end | x = −36 and x = 36 |
| Deck ends | x = −8 and x = 8 |
| Water edges (bank seams) | x = −6 and x = 6 |
| Road edges | z = −4 and z = 4 |
| Sidewalk edges | z = 4 and z = 6 |
| Vehicle route | (−36, 0) → (36, 0), elevation 0 at both ends, radius 1.2 |
| Pedestrian route | (−36, 5) → (36, 5), elevation 0 at both ends, radius 0.4 |
| Crest | 0.84 m across the span (x −8 to 8) |
| Scale anchors | 5 m vehicle; 2.4 m vehicle envelope; road 8 m wide (3 envelopes abreast); sidewalk 2 m; each approach 5.6 vehicle lengths |

## Contract addition: approved in principle, kept local

Integration approved optional `waterLevel`, `deckDepth` and `banks` in principle, as backward-compatible synthetic extensions. Per that direction, they stay in `fixtures/terrain.json` until the other teams agree and integration approves the shared schema change. The proposed keys:

- `waterLevel`: one elevation in metres
- `deckDepth`: metres
- `banks`: `[{side, x, top}]`

## Not verified

- **Real game data:** these checks have not been applied to it. Per issue #2 and AGENTS.md, that waits for approved source in this repository.
- **Driving and lateral checks:** no vehicle or pedestrian is simulated. Lateral slope (crossfall) is not modelled, because the contract has a single elevation per x.
