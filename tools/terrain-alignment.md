# Approach alignment checks (synthetic)

Work toward #2. Integration's direction: keep approved crests and lengthen approaches instead of lowering them. On a hillside, a longer approach has to curve. This tool checks a curved approach and can design one.

It uses synthetic fixtures only (`fixtures/alignment.json`): a 12 m hill over 96 m, a corridor, and two keep-out boxes. Nothing here comes from the game, its map or real coordinates. The same checks can run privately against approved real values.

## Run

```
node tools/terrain-alignment.mjs                    # check fixtures/alignment.json
node tools/terrain-alignment.mjs other.json --json  # report as JSON
node tools/terrain-alignment.mjs --svg view.svg     # plan and profile view (generated, keep untracked)
node tools/terrain-alignment.mjs --design           # curves that meet the site grade
node tools/terrain-alignment.mjs --design 0.10      # curves for a 10% target
node --test tools/terrain-alignment.test.mjs        # 16 tests
```

Exit codes: 0 pass, 1 findings, 2 unreadable or incomplete input.

## Model

- **Ground:** level below the foot line, a constant slope up to the crest line, then the crest platform at full rise.
- **Road:** a centreline from `road.from` to `road.to`. It can be a straight line, a `bend`, or a polyline of `points`.
  - A bend swings off the chord by `swing·sin(bends·π·t)`. One bend is a single sweeping curve; two make an S. Positive swing is to the left of the direction of travel.
  - The profile runs along the road's length: a level joint, a parabolic toe curve, a constant pitch, a parabolic cap curve, and a level joint at the crest.
  - Both end elevations are fixed. The crest is always the approved rise, and the start is the ground under it.
- **Crossfall:** the road is level across (fixed camber). Where the road runs diagonally across the slope, the hill's cross-slope shows up as cut on the uphill edge and fill on the downhill edge. So crossfall is checked through cut and fill, not as a surface tilt.

## Checks

| Check | Limit in the fixture | Finding when it fails |
|---|---|---|
| Steepest grade along the road | 8% (vehicle), 8.33% (pedestrian); the tighter applies | Lengthen the road from A m to at least B m (+C m), keeping the crest |
| Crest elevation | Exactly the approved rise | The approved crest must not change |
| Tie-ins | Level within 2% at both joints | Grade at the joint |
| Rate of grade change (toe and cap curves) | 2.5% per metre | Lengthen the toe or cap curve |
| Horizontal curve radius (circle through points 2 m either side) | 12 m | Radius and where |
| Cut and fill, at the centre and both edges | 2 m | Retaining wall or wider bench needed |
| Corridor | Road edges inside [−70, 70] | Where the edge leaves it |
| Keep-out boxes | Road edges outside every box; the last cap length may enter the crest court | Which box and where |
| Travel up and down | Every 0.25 m, no step beyond the grade plus 0.02 m | Steps, with climb and descent totals |

`requiredLength(rise, grade, toe, cap) = rise / grade + (toe + cap) / 2`

## Results on the fixture

```
PASS synthetic approach alignment: 154.43 m road, steepest 7.98%, min radius 16.4 m,
     cut 0.99 m, fill 0.99 m, crest held at 12 m, 2 trips
```

A straight climb up the same hill fails:

```
grade 13.04% at s=4 m exceeds 8%: lengthen the road from 96 m to at least 154 m (+58 m), keeping the crest
grade changes 3.26% per metre at s=1.25 m, over 2.5%: lengthen the toe or cap curve
```

### Design output

At 8%, the road needs 154 m:

| Curve | Swing | Min radius | Cut / fill | Result |
|---|---|---|---|---|
| 1 bend, east | −56.8 m | 16.5 m | 0.98 m | Pass |
| 1 bend, west | 56.8 m | 16.5 m | 0.98 m | Crosses the west parcel |
| 2 bends (S) | ±28.4 m | 8.4 m | 0.77 m | Radius under 12 m |
| 3 bends | ±19 m | 5.7 m | 0.70 m | Radius under 12 m |

At 10%, the road needs 124 m:

| Curve | Swing | Min radius | Cut / fill | Result |
|---|---|---|---|---|
| 1 bend, east | −36.4 m | 25.7 m | 0.64 m | Pass |
| 2 bends (S) | ±18.2 m | 12.9 m | 0.59 m | Pass |
| 1 bend, west | 36.4 m | 25.7 m | 0.64 m | Crosses the west parcel |
| 3 bends | ±12.2 m | 8.6 m | 0.57 m | Radius under 12 m |

**Reading the tables:**
- More bends mean less swing, but tighter curves.
- A single sweeping curve needs the most width, but gives the gentlest curves.
- The keep-outs decide which side it can swing to.

## Boundaries

- **Contract:** new files only. `crossing.json`, `terrain.json` and the shared contract are unchanged.
- **Real estate road:** no game files or coordinates are touched. Any change to the real road is for integration and the estate owner to decide, and AGENTS.md keeps the 14 m crest and the mansion placement. The tool helps with that decision but doesn't make it.

## Not verified

- **Simulation:** no vehicle is simulated. Off-tracking, sight distance, superelevation and braking aren't modelled.
- **Curve radius:** the 12 m minimum is a placeholder for a 5 m car at low speed, not an engineering standard.
- **Ground:** the hill is a single plane. Real ground, drainage and wall design are out of scope.
