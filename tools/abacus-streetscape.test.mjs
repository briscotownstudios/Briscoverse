import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { check, lampOn, illuminance, roadElevation } from './abacus-streetscape.mjs'
import { plan } from './abacus-plan.mjs'
import { groundAt } from './abacus-realism.mjs'

const read = f => JSON.parse(readFileSync(new URL('../fixtures/' + f, import.meta.url), 'utf8'))
const site = read('crossing.json'), street = read('abacus-streetscape.json')
const item = (s, id) => s.items.find(i => i.id === id)
const zone = (s, id) => s.clear.find(c => c.id === id)

test('streetscape passes on the shared crossing', () => {
  const r = check(site, street)
  assert.deepEqual(r.errors, [])
  assert.equal(r.minWalk, 1.5)
  assert.ok(r.sight.every(s => !s.blocker && s.clear > 0))
  assert.equal(r.sight.length, 8, 'two driveways x two routes x two directions')
})

test('shared fixture is read, not modified', () => {
  check(site, street)
  assert.deepEqual(site, read('crossing.json'))
})

test('lamps follow day and night', () => {
  assert.equal(lampOn(street, 60), false)
  assert.equal(lampOn(street, 2), false)
  assert.equal(lampOn(street, 0.5), true)
  assert.equal(lampOn(street, -30), true)
  for (const v of check(site, street).light) for (const m of ['fast', 'ultra']) {
    assert.equal(v[m].day.lampsOn, 0)
    assert.ok(v[m].night.lampsOn > 0)
    assert.ok(v[m].night.min >= street.rules.nightMinLux)
  }
})

test('fast and ultra show the same lit view within tolerance', () => {
  for (const v of check(site, street).light)
    assert.ok(v.fast.night.min >= street.rules.fastUltraMinRatio * v.ultra.night.min)
})

test('illuminance follows inverse-square cosine law', () => {
  const lamp = {at: [0, 0], height: 6, lumens: 4000}
  assert.ok(Math.abs(illuminance([0, 0], [lamp]) - 4000 / (2 * Math.PI) / 36) < 1e-9)
  assert.ok(illuminance([10, 0], [lamp]) < illuminance([5, 0], [lamp]))
})

test('base heights follow the road profile', () => {
  assert.equal(roadElevation(site.sections, -36), 0)
  assert.equal(roadElevation(site.sections, 0), 0.84)
  assert.ok(Math.abs(roadElevation(site.sections, 22) - 0.42) < 1e-9)
})

test('plan views show before and after without changing the shared props', () => {
  const before = plan(site, street, 'before'), after = plan(site, street, 'after')
  assert.ok(!/[HTLSD]/.test(before))
  for (const ch of ['H', 'T', 'L', 'S', 'D', 'P', '_']) assert.ok(after.includes(ch), ch)
  assert.equal((before.match(/P/g) ?? []).length, (after.match(/P/g) ?? []).length)
  assert.match(plan(site, street, 'day'), /0{5}/)
  assert.doesNotMatch(plan(site, street, 'night-ultra').split('\n')[18], /0/)
})

test('realism: grading, species and materials report on the passing fixture', () => {
  const r = check(site, street)
  const house = r.grading.find(g => g.id === 'abacus-house-east')
  assert.equal(house.gradeHigh, 0.68)
  assert.equal(house.foundationStep, 0.425)
  assert.ok(house.riser >= 0.1 && house.riser <= 0.19)
  assert.equal(r.trees.find(t => t.id === 'tree-w1').nearestHardscape, 'prop 0')
  assert.ok(r.trees.filter(t => t.rootGap !== undefined).every(t => t.rootGap >= street.species[t.species].rootClear))
  for (const m of r.materials) assert.ok(m.density.ultra >= street.quality.ultra.texelDensity && m.density.fast >= street.quality.fast.texelDensity, m.name)
  const path = r.grading.find(g => g.id === 'path-east')
  assert.deepEqual([path.naturalCrossSlope, path.crossSlope, path.running, path.edgeCutFill], [0.03, 0.015, 0.02, 0.011])
  assert.ok(!r.warnings.some(w => w.includes('cross-slope') || w.includes('swale')))
  assert.ok(r.warnings.every(w => !r.errors.includes(w)))
})

test('lot ground matches the heights terrain published for parcels 1 and 2 (0079d0d)', () => {
  const g = (x, z) => Math.round(groundAt(site, 0.02, x, z) * 100) / 100
  assert.deepEqual([g(-34, 9), g(-13, 22), g(13, 22), g(34, 9)], [0.12, 1.01, 1.01, 0.12])
  assert.equal(g(0, 6), 0.84, 'meets the walk edge with no step')
})

test('fixtures/terrain.json parcelGround overrides the abacus mirror when present', () => {
  assert.match(check(site, street).hooks[0], /abacus mirror/)
  const same = check(site, street, {parcelGround: {drainToStreet: 0.02}})
  assert.deepEqual(same.errors, [])
  assert.match(same.hooks[0], /fixtures\/terrain\.json/)
  assert.ok(!same.warnings.some(w => w.includes('differs')))
  const steeper = check(site, street, {parcelGround: {drainToStreet: 0.04}})
  assert.ok(steeper.warnings.some(w => w.includes('differs from abacus mirror')))
  assert.ok(steeper.grading[0].gradeHigh > same.grading[0].gradeHigh)
})

test('shrub beds stay below the sightline block height', () => {
  for (const s of street.items.filter(i => i.kind === 'shrub')) assert.ok(s.height <= street.rules.sightBlockHeight)
  assert.match(plan(site, street, 'after'), /b{3}/)
})

for (const [reason, breakIt] of [
  ['site: ', (s, f) => { s.parcels[0][1] = 3 }],
  ['streetscape version', (s, f) => { f.unit = 'ft' }],
  ['invalid streetscape items', (s, f) => { f.items.push({id: 'x', kind: 'bench'}) }],
  ['duplicate ids', (s, f) => { f.items.push({...item(f, 'lamp-w1')}) }],
  ['outside parcels', (s, f) => { item(f, 'lamp-w1').at = [-31, 7] }],
  ['overlaps existing prop 1', (s, f) => { item(f, 'lamp-e1').at = [14.5, 10.5] }],
  ['overlaps existing prop 0', (s, f) => { f.houses[0].footprint = [-25, 12, -15, 19] }],
  ['overlaps tree-w1', (s, f) => { item(f, 'lamp-w1').at = [-32, 15] }],
  ['drive-west blocked by curb', (s, f) => { item(f, 'curb-w1').rect[2] = -18 }],
  ['path-east blocked by lamp-e2', (s, f) => { item(f, 'lamp-e2').at = [27, 10] }],
  ['does not reach the frontage', (s, f) => { zone(f, 'drive-east').rect[1] = 10 }],
  ['headroom blocked by tree-e1', (s, f) => { item(f, 'tree-e1').canopyRadius = 3.2; item(f, 'tree-e1').height = 8 }],
  ['canopy below sidewalk headroom', (s, f) => { item(f, 'tree-w1').at = [-33, 10]; item(f, 'tree-w1').canopyRadius = 4.5; item(f, 'tree-w1').canopyBase = 1.9 }],
  ['canopy touches abacus-house-east', (s, f) => { item(f, 'tree-e2').canopyRadius = 2 }],
  ['path-east walking clearance 0.9', (s, f) => { zone(f, 'path-east').rect = [26.55, 9, 27.45, 12] }],
  ['sightline -X blocked by abacus-sight-hedge', (s, f) => { f.items.push({id: 'abacus-sight-hedge', kind: 'curb', rect: [15.5, 9.2, 17.5, 9.8], height: 1.2}) }],
  ['door width out of scale', (s, f) => { f.houses[0].door.width = 1.4 }],
  ['door height out of scale', (s, f) => { f.houses[0].door.height = 1.6 }],
  ['footprint does not match prop 0', (s, f) => { f.houses[0].footprint = [22, 12, 33, 21] }],
  ['setback does not match prop 0', (s, f) => { f.houses[0].footprint = [22, 14.5, 31.5, 21.5]; zone(f, 'path-east').rect[3] = 14.5 }],
  ['door has no clear path', (s, f) => { f.houses[0].door.x = 24 }],
  ['driveway too narrow', (s, f) => { zone(f, 'drive-west').rect[0] = -19 }],
  ['lamp height out of scale', (s, f) => { item(f, 'lamp-w2').height = 12 }],
  ['tree out of scale', (s, f) => { item(f, 'tree-w1').height = 45 }],
  ['sign panel below headroom', (s, f) => { item(f, 'sign-w').panelBottom = 1.8 }],
  ['curb height out of scale', (s, f) => { item(f, 'curb-e1').height = 0.4 }],
  ['lamps lit during day', (s, f) => { f.rules.lampOnBelowSunElevation = 50 }],
  ['night minimum', (s, f) => { f.items = f.items.filter(i => !['lamp-w1', 'lamp-w2'].includes(i.id)) }],
  ['fast/ultra lighting mismatch', (s, f) => { f.quality.fast.maxDynamicLights = 1; f.rules.nightMinLux = 0; f.rules.nightAvgLux = 0 }],
  ['invalid grading, pbr or materials', (s, f) => { delete f.grading }],
  ['above highest grade, needs 0.15', (s, f) => { f.houses[0].floorY = 0.5 }],
  ['door riser', (s, f) => { f.houses[0].door.steps = 2 }],
  ['needs steps', (s, f) => { f.houses[0].door.steps = 0 }],
  ['has no reference entry', (s, f) => { item(f, 'tree-e1').species = 'Quercus imaginaria' }],
  ['exceeds Cercis canadensis mature 9 m', (s, f) => { item(f, 'tree-w2').height = 10; item(f, 'tree-w2').canopyBase = 2.2 }],
  ['mature spread', (s, f) => { item(f, 'tree-w2').canopyRadius = 5.5 }],
  ['root zone needs 0.9', (s, f) => { item(f, 'tree-w2').at = [-15.9, 15] }],
  ['exceeds Buxus Green Velvet mature', (s, f) => { item(f, 'shrubs-e1').height = 1.5 }],
  ['blocked by abacus-tall-shrub', (s, f) => { f.items.push({id: 'abacus-tall-shrub', kind: 'shrub', species: 'Buxus Green Velvet', rect: [18.5, 12, 19.5, 13], height: 0.6}) }],
  ['is not defined', (s, f) => { f.houses[0].materials.roof = 'slate-unknown' }],
  ['not physically plausible for dielectric', (s, f) => { f.surfaces.materials.turf.albedo = 0.97 }],
  ['not physically plausible for metal', (s, f) => { f.surfaces.materials['aluminum-sign'].albedo = 0.3 }],
  ['ultra texel density', (s, f) => { f.surfaces.materials['broom-concrete'].tile = 8 }],
  ['designed cross-slope 2.5%', (s, f) => { zone(f, 'path-east').crossSlope = 0.025 }],
  ['path-east local regrade 0.011 m', (s, f) => { f.grading.maxLocalCutFill = 0.01 }],
  ['running slope', (s, f) => { f.grading.ground.drainToStreet = 0.06; f.houses[0].floorY = 2 ; f.houses[0].door.steps = 9 }],
  ['rear swale 3.5 m wider', (s, f) => { f.houses[0].rearSwale.width = 3.5 }],
  ['rear swale depth', (s, f) => { f.houses[0].rearSwale.depth = 0.5 }],
  ['rear swale fall', (s, f) => { f.houses[0].rearSwale.fall = 0.005 }],
  ['shrub bed on the sidewalk', (s, f) => { item(f, 'shrubs-w').rect = [-29.5, 4.5, -24, 5.5] }]
]) test('detects: ' + reason, () => {
  const s = structuredClone(site), f = structuredClone(street)
  breakIt(s, f)
  const errors = check(s, f).errors
  assert.ok(errors.some(e => e.includes(reason)), errors.join('\n') || 'no errors')
})
