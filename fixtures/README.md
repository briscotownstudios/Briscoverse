# Synthetic bridge example

This small, invented crossing gives all three teams a common JSON input. Keep real maps, source, assets, coordinates and logs out of this public fixture.

From the repository root with Node 22 or later, run these commands. No packages or network access are needed.

```sh
node tools/check-crossing.mjs fixtures/crossing.json
node --test tools/check-crossing.test.mjs
```

The checker accepts an alternate JSON path. It exits with 0 for a pass, 1 for rejected geometry and 2 for a read or JSON error. The tests create broken variants in memory, preserving the original.

## Coordinate contract

All lengths use meters. Each horizontal rectangle is `[minX, minZ, maxX, maxZ]`. Positive X runs from the left approach across the bridge to the right approach. Positive Z points toward the sidewalk. Touching edges are allowed. The three sections give road and sidewalk rectangles and a pair of Y elevations at their X endpoints. Interpolate Y linearly within each section. Adjacent endpoints must match exactly.

Water runs across the road beneath the deck. Routes follow the full X range at a constant Z. The radius is a lateral clearance envelope. Parcel rectangles are reserved for scenery, and each prop footprint must fit inside one parcel.

| Work | Starting input | Further checks |
| --- | --- | --- |
| Terrain, issue #2 | Sections, deck and water | Grade, bank transitions and travel both ways |
| Route diagnostics, issue #1 | Routes and section bounds | Report sampled clearance, failure locations and timing |
| Street detail, issue #3 | Parcels and props | Check sightlines, walking clearance and lighting |

The shared checker tests static geometry. It does not simulate vehicles, render graphics, evaluate engineering safety or verify gameplay.
