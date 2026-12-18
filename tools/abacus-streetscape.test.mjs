import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { check, lampOn, illuminance, roadElevation } from './abacus-streetscape.mjs'
import { plan } from './abacus-plan.mjs'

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
  ['fast/ultra lighting mismatch', (s, f) => { f.quality.fast.maxDynamicLights = 1; f.rules.nightMinLux = 0; f.rules.nightAvgLux = 0 }]
]) test('detects: ' + reason, () => {
  const s = structuredClone(site), f = structuredClone(street)
  breakIt(s, f)
  const errors = check(s, f).errors
  assert.ok(errors.some(e => e.includes(reason)), errors.join('\n') || 'no errors')
})
