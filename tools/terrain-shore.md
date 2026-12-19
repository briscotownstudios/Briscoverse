# Shoreline checks (synthetic)

Work toward #2. Terrain owns landforms and water boundaries. This tool checks where land meets water around an island or a lake, then hands the shoreline to dock-layout and the environment team.

It uses a synthetic fixture only (`fixtures/shore.json`): an invented five-sided island, 420 m around, with one beach, three banks and one quay. Nothing here comes from the game, its map or real coordinates. The same checks can run privately against approved real values.

## Run

```
node tools/terrain-shore.mjs                    # check fixtures/shore.json
node tools/terrain-shore.mjs other.json --json  # full report, with the handoff block
node tools/terrain-shore.mjs --svg view.svg     # plan and cross-sections (generated, keep untracked)
node --test tools/terrain-shore.test.mjs        # 18 tests
```

Exit codes: 0 pass, 1 findings, 2 unreadable or incomplete input.

## Model

- **Shoreline:** a closed ring of segments, each with `id`, `type` (`beach`, `bank` or `quay`), `from` and `to` as `[x, z]` in metres. Each segment must start where the previous one ends. The last segment closes the ring back to the first. `body` says which side is land: inside an `island`, outside a `lake`. Either winding order works.
- **Ground across the shoreline:** ground height is a function of `d`, the distance inland from the shoreline (negative under the water). The `profiles` give that function by type, in absolute heights:
  - **Beach:** a gentle linear rise at `slope` from `edge` at the shoreline to `top`, then flat.
  - **Bank:** the same shape, but steeper.
  - **Quay:** a vertical wall at the shoreline, from `foot` under the water up to `deck`, then flat.
- **Bed:** under the water, the bed falls seaward at `bed.slope` from the shoreline (from the wall's foot at a quay), down to `bed.floor`.
- **Water:** a flat plane at `waterLevel`. The water surface is drawn as a sheet that ends `sheetOverlap` metres past the shoreline. Positive means it tucks under the land; negative means it stops short over the water.
- **Camera:** `near`, `far`, `depthBits`, the `viewDistances` to report, and the `requiredView` that must stay flicker-free.
- **Depth resolution:** at view distance d, a standard perspective depth buffer resolves `d²(far − near) / (far · near · 2^bits)`. With far ≫ near, that is the usual `d² / (near · 2^bits)`. Two surfaces closer than that at the same pixel flicker.
- **Exact geometry:** each profile is a polyline, so band widths, leak widths and the heights under the sheet's edge are computed exactly on it, not sampled. Bisection finds the largest depth step that keeps a band within its limit. The farthest flicker-free distance and the near plane needed both follow from that step.

### Calls a reviewer should check

- **Profiles are per type, not per segment.** A broken type reports once for each of its segments: three banks give three findings. Per-segment overrides would be a small addition if the teams need them.
- **Heights are absolute.** That includes the `edge` height at the shoreline. Raising `waterLevel` alone therefore floods beaches, which is the real failure. A test shifts land and water together and gets identical results.
- **Freeboard:** the quay has two limits. `quayFreeboard` (1 m) is the deck rule in check 2. `freeboard` (0.5 m) is the rule for land inland of the setback in check 3, which applies to banks and quays but not to beaches.
- **Flicker counts only where the sheet exists:** from the bed's floor toe out in the water to `sheetOverlap`. Open water beyond the floor toe is excluded; the fixture's 5 m floor is far deeper than any depth step up to the far plane.
- **A flicker band is near-coincident ground on either side of where the sheet crosses the ground.** Any two surfaces that meet have such a band, so "flicker-free" means the band is within `limits.flickerBand`, not zero.
- **A sheet edge at or above the ground counts as tucked.** So a negative overlap still passes over ground that stands above the water. A gap below the water passes up to `limits.edgeGap`.
- **A leak is measured only inside the sheet's overlap.** Dry land below the water level that the sheet doesn't reach shows up instead as a floating sheet edge (check 5). Where the ground at the shoreline is below the water, the fix the check offers is to raise the ground, never to extend the sheet, because that would widen the leak.
- **The setback line uses mitred corners.** It is only computed for a closed, simple shoreline. It is reported as folded if it crosses itself, flips its winding, or grows inward for an island or shrinks for a lake.
- **"At least" values round up, and "flicker-free only to" values round down,** so a suggested fix is always enough.

## Checks

All limits live in `fixtures/shore.json` under `limits`, in metres or as fractions.

| Check | Limit in the fixture | Finding when it fails |
|---|---|---|
| 1. Closure | Each segment starts exactly where the previous one ends, and the ring closes | Close the gap between A, ending at (x, z), and B, starting at (x, z) |
| 1. Simplicity | No segment crosses or touches another, and no neighbour doubles back along the same line | A and B cross at (x, z): move their ends. Or: B doubles back over A: remove the overlap |
| 2. Beach slope | At most `beachSlope`, 1:12 (walkable) | Widen it from A m to at least B m, keeping its top |
| 2. Bank slope | At most `bankSlope`, 1:1 | Widen it from A m to at least B m, keeping its top |
| 2. Quay deck | At least `quayFreeboard`, 1 m above the water | Raise the deck from A m to at least B m above the water |
| 3. Freeboard | Inland of `setback` (4 m), land at least `freeboard` (0.5 m) above the water, beaches exempt. The setback line must not fold | Raise the top or deck. Or steepen it from 1:A to at least 1:B, or move the setback inland to C m. Or reduce the setback |
| 4. Depth flicker | Near-coincident band at most `flickerBand` (1 m) at `requiredView` (200 m) | Band, and how far it stays flicker-free: raise the near plane from A m to at least B m, or steepen the ground and bed at the water |
| 5. Edge overhang | Sheet edge at most `edgeGap` (0.05 m) above the ground beneath it, unless tucked under land above the water | Extend `sheetOverlap` from A m to at least B m. Or, where the shore is drowned, raise the ground at the shoreline |
| 6. Leak | Width of land the sheet shows on (sheet above the ground inside the overlap) at most `leak` (0 m) | Raise the ground there by at least A m, or move the shoreline B m inland to the waterline |

## Results on the fixture

```
PASS synthetic shoreline: island of 5 segments, closed and simple (420 m); beach 1:20, bank 1:2,
     quay deck 1.5 m above water; at least 1.5 m freeboard past the 4 m setback;
     flicker-free to 289.6 m (needs 200 m); sheet edge tucked under all 5; no leaks
```

Depth resolution with a 0.1 m near plane, a 2000 m far plane and 24 bits: 0.0015 m at 50 m, 0.006 m at 100 m, 0.0238 m at 200 m, 0.0954 m at 400 m.

| Segment | Type | Slope | Freeboard at setback | Band at 50 / 100 / 200 / 400 m | Flicker-free to | Sheet edge | Leak |
|---|---|---|---|---|---|---|---|
| south beach | beach | 1:20, 30 m wide | exempt | 0.045 / 0.179 / 0.715 / 1.454 m | 289.6 m | tucked 0.025 m | 0 |
| southeast, north, west bank | bank | 1:2, 3 m wide | 1.5 m | 0.018 / 0.072 / 0.286 / 1.144 m | 373.9 m | tucked 0.25 m | 0 |
| northeast quay | quay | wall | 1.5 m (deck) | 0 at every distance | 2000 m (far plane) | tucked 1.5 m | 0 |

**Reading the table:**
- The gentle beach limits the view distance. The bed and the sand both meet the water at a shallow angle, so a small depth step covers a wide band.
- A quay wall meets the water square-on and never flickers.
- A larger `sheetOverlap` hides the sheet's edge better, but widens the band on a beach. At 1 m instead of 0.5 m, the beach is flicker-free only to about 236 m.

### One broken variant per check (from the tests)

| Change | Finding |
|---|---|
| Southeast bank ends at (90, 0.5) | close the 0.5 m gap between southeast bank, ending at (90, 0.5), and northeast quay, starting at (90, 0) |
| Quay and north bank pulled to (−20, −60) | south beach and northeast quay cross at (16.67, -40): move their ends so the shoreline does not cross itself |
| Beach slope 1:10 | south beach slope 1:10 is steeper than the 1:12 walkable limit: widen it from 15 m to at least 18.01 m, keeping its top 1.5 m above the water |
| Bank slope 1:0.67 | west bank slope 1:0.67 is steeper than the 1:1 limit: widen it from 1 m to at least 1.5 m, keeping its top 1.5 m above the water |
| Quay deck 0.8 m | raise northeast quay deck from 0.8 m to at least 1 m above the water (+0.2 m) |
| Bank slope 1:10 | north bank stands 0.4 m above the water at the 4 m setback, under the 0.5 m freeboard: steepen it from 1:10 to at least 1:8, or move the setback inland from 4 m to at least 5 m |
| Setback 50 m | the 50 m setback line folds over itself: reduce the setback or widen the land |
| Near plane 0.02 m | south beach: land and water flicker across a 1.692 m band at 200 m, over 1 m (flicker-free only to 129.5 m): raise the near plane from 0.02 m to at least 0.048 m, or steepen the ground and bed where they meet the water |
| `sheetOverlap` −1 m | northeast quay: the water sheet's edge floats 3.1 m above the ground 1 m short of the shoreline: extend sheetOverlap from -1 m to at least 0 m (positive tucks it under the land) |
| Water raised to 0.2 m | south beach: water shows 0.5 m onto the land, up to 0.2 m deep: raise the ground there by at least 0.2 m, or move the shoreline 4 m inland to the waterline |

The last change also floats the beach's sheet edge by 0.175 m. The other checks stay clean in each case, and the tests assert that.

### Handoff for dock-layout and the environment team

`--json` prints this under `handoff`. All values are synthetic metres.

| Item | Value |
|---|---|
| Water | level 0; sheet ends 0.5 m under the land |
| Segments | south beach (beach) (−60, −40) → (60, −40); southeast bank (60, −40) → (90, 0); northeast quay (90, 0) → (60, 40); north bank (60, 40) → (−60, 40); west bank (−60, 40) → (−60, −40). Each has its length, landward unit normal and heights |
| Quay | deck 1.5 m, wall foot −3 m, 3 m of water at the wall, landward normal (−0.8, −0.6) |
| Setback line, 4 m | (−56, −36), (58, −36), (85, 0), (58, 36), (−56, 36) |
| Beach extent | south beach, 30 m deep at 1:20 from 0 m to 1.5 m: (−60, −40), (60, −40), (60, −10), (−60, −10) |

A lake with the same ring sets back outward instead: (−64, −44), (62, −44), (95, 0), (62, 44), (−64, 44).

## Boundaries

- **Contract:** new files only. `crossing.json`, `terrain.json`, `alignment.json`, the shared contract and the README are unchanged. The proposed keys stay in `fixtures/shore.json` until the teams agree and integration approves a shared schema:
  - `body`, `waterLevel`, `shoreline`, `profiles`, `bed`, `sheetOverlap`, `setback`, `camera`
  - `limits.beachSlope`, `bankSlope`, `quayFreeboard`, `freeboard`, `flickerBand`, `edgeGap`, `leak`
- **Harbour and water code:** no game files, `swim.js`, collisions or harbour geometry are touched. Dock-layout verifies the existing port, marina, ships and collision boundaries before using this handoff, and integration decides any change to the real coastline.

## Not verified

- **Rendering:** no GPU, shader or engine was run. The depth model assumes a standard (not reversed or logarithmic) perspective buffer, with uniform precision in window depth. Real drivers, polygon offset, water shaders, waves and transparency sorting can move the band either way.
- **Corners:** the ground at a joint between two types (beach to bank, bank to quay) is not modelled. The beach extent is a simple strip off its segment, and isn't checked against neighbouring segments or the setback line.
- **Terrain mesh:** the profiles are ideal functions of distance from the shoreline. A heightfield's grid spacing and triangulation near the waterline are not modelled. Neither are tides, wave run-up, erosion or drainage.
- **Limits:** the 1:12 walkable slope matches the crossing checks. The 1:1 bank, 1 m quay freeboard, 1 m flicker band, 5 cm edge gap and 200 m view are placeholders for the teams to agree, not engineering or platform standards.
- **Real game data:** these checks have not been applied to it. Per issue #2 and AGENTS.md, that waits for approved source.
