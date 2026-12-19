# High-speed rail alignment checks (synthetic)

Work toward #2. The terrain team owns the corridor for the Silver Brisco Bullet, a high-speed passenger line. This tool checks the line's alignment across the ground and hands the terrain and environment teams a sampled centreline, the station boxes and the structure extents.

It uses synthetic fixtures only (`fixtures/rail.json`): a 13.2 km line with two stations, a valley and a ridge, a town and a lake. Every number is invented and round. Nothing here comes from the game, its map or real coordinates. The same checks can run privately against approved real values.

## Run

```
node tools/terrain-rail.mjs                    # check fixtures/rail.json
node tools/terrain-rail.mjs other.json --json  # full report and handoff as JSON
node tools/terrain-rail.mjs --svg view.svg     # plan and profile view (generated, keep untracked)
node --test tools/terrain-rail.test.mjs        # 18 tests
```

Exit codes: 0 pass, 1 findings, 2 unreadable or incomplete input.

## Model

- **Units:** lengths in metres. Cant, cant deficiency and rail centres are in millimetres, as railways quote them. Speed is in km/h.
- **Plan:** a horizontal alignment from `plan.start`, heading `plan.heading` degrees from +x toward +z. It's a list of `tangent` and `curve` elements. Each curve is a circular arc (`radius`, `length`, `turn` left or right, `cant`) with a clothoid `transition` of the given length at each end. In a clothoid the curvature runs linearly from 0 to 1/R, and the cant ramps with it. The line is integrated every 1 m with the exact clothoid heading.
- **Profile:** PVIs `{s, y}` along the chainage. Grades are constant between PVIs. Each interior PVI has a parabolic vertical curve of length `radius × |grade change|`, centred on it, so the grades either side stay exact. The profile must run from s = 0 to the plan's length.
- **Ground:** a `base` level with raised-cosine `valley` and `ridge` features. Their axes run along z, so the ground depends on x only.
- **Stations:** `name`, platform centre `at` (chainage) and `platform` length. The station box is the platform length by the corridor width.
- **Design inputs:** `design.speed`, `maxCant`, `maxDeficiency` and `railCentres` (1500 mm on standard gauge).
- **Rail level:** top of rail on the centreline. Earthworks are measured as rail level minus ground on the centreline.

## Checks

All limits are in `fixtures/rail.json`. They are typical high-speed values, set as invented design limits for this example, not taken from a cited standard.

| # | Check | Limit in the fixture | Finding when it fails |
|---|---|---|---|
| 1 | Grade between PVIs | ≤ 2.5% ruling grade | Lengthen it from A m to at least B m (+C m), keeping both levels |
| 1 | Stations level | ≤ 0.25% over the platform plus 100 m at each end | Move the vertical curve at PVI s=P at least D m later/earlier, or flatten the grade |
| 2 | Curve radius | ≥ R_min = 4088.4 m at 300 km/h, 160 mm cant, 100 mm deficiency | It supports V km/h; ease it to at least R m |
| 2 | Cant and deficiency per curve | Cant ≤ 160 mm; equilibrium cant − applied cant ≤ 100 mm | Reduce the cant, or raise it to at least E mm |
| 3 | Transition length | ≥ (V/3.6) × max(cant ÷ 50 mm/s, deficiency ÷ 60 mm/s) | Lengthen the transitions from A m to at least B m |
| 4 | Vertical curves | Radius ≥ (V/3.6)² ÷ 0.25 m/s² = 27,778 m (K ≥ 277.8 m per 1%). Curves must not overlap or run past the ends | Lengthen it from A m to at least B m; move the PVIs apart |
| 5 | Station plan | Platform on tangent track, or a radius ≥ 10,000 m | Put it on tangent track or a radius of at least 10,000 m |
| 6 | Earthworks | Fill ≤ 12 m, cut ≤ 15 m | Not a failure: beyond the limit the run becomes a viaduct or tunnel, reported with its extent and counted |
| 7 | Corridor clearance | Structure gauge half-width 6 m fits the 40 m corridor; corridor edges stay out of every keep-out polygon | Shift the alignment at least D m away, reroute around it, or widen the corridor |

The radius formula, with V in km/h and E, I and C in mm:

```
R_min = V² / (127 · (E + I) / C)          127 = 3.6² × 9.81, rounded
      = 300² / (127 × (160 + 100) / 1500) = 4088.4 m
```

`(E + I) / C` is the cant as a fraction of the rail-centre distance. The brief's "cant and deficiency in mm/1000 terms" reads as C = 1000. That gives 2725.6 m, two-thirds of the standard-gauge value, so this tool keeps C as an input set to 1500 mm. The same relation gives the supported speed `V = √(127 · R · (E + I) / C)` and the equilibrium cant `C · V² / (127 · R)`.

## Results on the fixture

```
PASS synthetic rail alignment: 13.2 km at 300 km/h, R_min 4088.4 m (tightest 5000 m), steepest 1.5%,
     2 stations level on tangent, 1 viaduct(s), 1 tunnel(s), keep-outs clear by 40 m
```

| Item | Value |
|---|---|
| Curves | 2 × R 5000 m, 160 mm cant, 52.6 mm deficiency, 300 m transitions (267 m needed) |
| Grades | 0, −1%, +1%, 0, +1.5%, −1.5%, 0 |
| Vertical curves | 6 × R 30,000 m (K 300) |
| Stations | West s = 800–1200 m and East s = 12,000–12,400 m, both level at rail 101 m and on tangent track |
| Viaduct | s = 3798.4–5269.2 m (1470.8 m), up to 17.52 m above the valley floor |
| Tunnel | s = 9237.5–10,176.6 m (939.1 m), up to 22.5 m below the ridge |
| Earthworks elsewhere | Fill up to 11.81 m, cut up to 14.9 m |
| Keep-outs | Town 40 m clear of the corridor edge, lake 122 m clear |

Broken variants in the tests give findings such as:

```
grade 3% from s=7600 to s=9600 m exceeds the 2.5% ruling grade: lengthen it from 2000 m to at least 2400 m (+400 m), keeping both levels
curve 1 (s=3000–4600 m) radius 3000 m is under 4089 m for 300 km/h: it supports 256 km/h at 160 mm cant and 100 mm deficiency; ease it to at least 4089 m
lengthen the transitions of curve 2 (s=8600–10000 m) from 200 m to at least 267 m for its 160 mm cant at 300 km/h
sag curve at PVI s=4500 m has radius 20000 m (K 200), under 27778 m for 300 km/h at 0.25 m/s²: lengthen it from 400 m to at least 555.6 m
station West is on a -0.5% grade at s=2000 m; keep it within 0.25% from s=1400 to s=2000 m (platform plus 100 m each end): move the vertical curve at PVI s=2000 m at least 150 m later
platform of station West is on a 8000 m radius at s=900 m: put it on tangent track or a radius of at least 10000 m
corridor enters keep-out "town" by 20 m from s=340 to s=1660 m: shift the alignment at least 20 m away from it
```

### Handoff for the terrain and environment teams

`--json` includes `handoff`:

- `centreline`: every 20 m (661 points), each with `s`, `x`, `z`, `heading` in degrees, `ground` level, `rail` level, `height` (rail minus ground, negative in cut) and `on` (`earthworks`, `viaduct` or `tunnel`)
- `stations`: name, chainage range, rail level, heading, and the four box corners in [x, z]
- `viaducts` and `tunnels`: chainage `from` and `to`, length, peak height or depth, and the [x, z] end points
- `keepOutConflicts`: name, chainage range and depth for each keep-out the corridor enters (empty on the fixture)
- `corridor`: width and structure gauge half-width

## Boundaries

- **Contract:** new files only. `crossing.json`, `terrain.json`, `alignment.json`, the shared contract and the other tools are unchanged.
- **Real railway:** no game files, map or coordinates are touched. Where the real line runs, and whether it uses this format, is for integration to decide. AGENTS.md keeps the 14 m crest and the mansion placement, and this tool doesn't touch either.
- **Ownership:** the handoff is terrain's proposal. The environment team decides how to dress viaducts, portals and stations.

## Not verified

- **Standards:** the limits are typical high-speed values, set as invented design limits, not an engineering standard. Cant excess for slower trains, cant ramp gradient, the rate of change of curvature for jerk, and sight lines aren't checked.
- **Geometry:** there are no compound curves or curves without transitions back to zero curvature. The horizontal and vertical curves aren't coordinated, so a vertical curve can sit on a transition. The keep-out sampling resolution is 20 m.
- **Earthworks:** only the centreline height is measured. Side slopes, the earthwork footprint against the corridor width, the cut and fill balance, tunnel cover and portal design aren't modelled. Structures are found by limit alone, and short runs aren't merged or treated as retaining walls.
- **Ground:** the ground is a smooth synthetic function of x, not a surveyed surface. Drainage and the water table are out of scope.
- **Operations:** no train is simulated. Track structure, signalling, run times and the live game aren't covered.
