import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { analyse, elevation, svg, requiredApproach, lengthen, groundAt, parcelGround } from './terrain-crossing.mjs'

const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const crossing = load('crossing.json'), terrain = load('terrain.json')

test('continuous synthetic terrain passes', () => {
  const r = analyse(crossing, terrain)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.grades.map(g => g.grade), ['3%', '0%', '-3%'])
  assert.equal(r.gradeOverVehicle, '3%')
  assert.equal(r.deck.clearance, 1.34)
})

test('elevation interpolates within sections and joins exactly', () => {
  assert.equal(elevation(crossing.sections, -36), 0)
  assert.equal(elevation(crossing.sections, -22), 0.42)
  assert.equal(elevation(crossing.sections, -8), 0.84)
  assert.equal(elevation(crossing.sections, 36), 0)
  assert.equal(elevation(crossing.sections, 40), null)
})

test('both routes travel both ways with mirrored climb and descent', () => {
  const { trips } = analyse(crossing, terrain)
  assert.equal(trips.length, 4)
  for (const kind of ['pedestrian', 'vehicle']) {
    const f = trips.find(t => t.kind === kind && t.direction === 'forward')
    const b = trips.find(t => t.kind === kind && t.direction === 'reverse')
    assert.deepEqual(f.surfaces, ['left', 'span', 'right'])
    assert.deepEqual(b.surfaces, ['right', 'span', 'left'])
    assert.deepEqual(f.from, b.to)
    assert.equal(f.climb, b.descent)
    assert.equal(f.descent, b.climb)
    assert.equal(f.climb, 0.84)
  }
})

test('handoff records tie-ins, edges, endpoints and scale anchors', () => {
  const { handoff } = analyse(crossing, terrain)
  assert.deepEqual(handoff.tieIns, { approachStart: -36, leftDeckEnd: -8, leftWaterEdge: -6, rightWaterEdge: 6, rightDeckEnd: 8, approachEnd: 36 })
  assert.deepEqual(handoff.roadEdges.z, [-4, 4])
  assert.deepEqual(handoff.walkEdges.z, [4, 6])
  assert.deepEqual(handoff.routeEndpoints.vehicle.start, [-36, 0, 0])
  assert.deepEqual(handoff.routeEndpoints.pedestrian.end, [36, 5, 0])
  assert.equal(handoff.scaleAnchors.vehiclesAbreast, 3)
  assert.equal(handoff.scaleAnchors.approachLengthInVehicles, 5.6)
})

test('approaches report the length their rise needs', () => {
  assert.deepEqual(requiredApproach(crossing, terrain, 'left'), { id: 'left', length: 28, rise: 0.84, requiredLength: 14 })
  const { approaches } = analyse(crossing, terrain)
  assert.deepEqual(approaches.map(a => a.spare), [14, 14])
})

// Integration direction on #2: keep approved crests, lengthen approaches.
const raised = () => {
  const c = structuredClone(crossing), t = structuredClone(terrain)
  c.sections[0].elevation[1] = 3; c.sections[1].elevation = [3, 3]; c.sections[2].elevation[0] = 3
  t.preserve[0].y = 3
  return [c, t]
}

test('a raised crest is fixed by lengthening, not lowering', () => {
  const [c, t] = raised(), before = analyse(c, t)
  assert.ok(before.errors.includes('lengthen left approach from 28 m to at least 50 m (+22 m), keeping the crest'))
  assert.ok(before.errors.includes('lengthen right approach from 28 m to at least 50 m (+22 m), keeping the crest'))
  const fixed = lengthen(lengthen(c, 'left', 50), 'right', 50), after = analyse(fixed, t)
  // The road now passes. Lots beside a 6% approach slope 6.32%, over the
  // 5% buildable limit: a knock-on for the environment team, reported, not hidden.
  assert.deepEqual(after.errors.filter(e => !e.startsWith('parcel')), [])
  assert.deepEqual(after.errors.filter(e => e.startsWith('parcel')), ['parcel 1 ground slopes 6.32%, over 5%', 'parcel 2 ground slopes 6.32%, over 5%'])
  assert.equal(elevation(fixed.sections, 0), 3)
  assert.equal(after.handoff.tieIns.approachStart, -58)
  assert.equal(after.handoff.tieIns.approachEnd, 58)
  assert.deepEqual(after.grades.map(g => g.grade), ['6%', '0%', '-6%'])
})

test('lengthening keeps the inner ends, deck and crest in place', () => {
  const longer = lengthen(crossing, 'left', 40)
  assert.deepEqual(longer.sections[0].road, [-48, -4, -8, 4])
  assert.deepEqual(longer.sections[0].walk, [-48, 4, -8, 6])
  assert.deepEqual(longer.sections[1], crossing.sections[1])
  assert.deepEqual(longer.deck, crossing.deck)
  assert.deepEqual(analyse(longer, terrain).errors, [])
})

test('profile view renders for a passing crossing', () => {
  const out = svg(crossing, terrain, analyse(crossing, terrain))
  assert.match(out, /^<svg/)
  assert.match(out, /PASS/)
})

for (const [reason, breakCrossing, breakTerrain] of [
  ['crossing contract', c => { c.sections[2].road[0] += 0.5 }, null],
  ['terrain: expected version 1', null, t => { t.unit = 'ft' }],
  ['exceeds 8%', c => { c.sections[0].elevation[1] = 3; c.sections[1].elevation = [3, 3]; c.sections[2].elevation[0] = 3 }, null],
  ['grade break', null, t => { t.limits.gradeBreak = 0.02 }],
  ['breakover', null, t => { t.vehicle.groundClearance = 0.02 }],
  ['deck clearance', null, t => { t.deckDepth = 1.5 }],
  ['deck bearing', null, t => { t.limits.deckBearing = 3 }],
  ['left bank seam', null, t => { t.banks[0].x = -5.5 }],
  ['within 0.3 m of the water', null, t => { t.banks[1].top = -0.9 }],
  ['rises above the deck soffit', null, t => { t.banks[0].top = 0.5 }],
  ['right bank missing', null, t => { t.banks.pop() }],
  ['crest elevation changed', c => { c.sections[0].elevation[1] = 1; c.sections[1].elevation = [1, 1]; c.sections[2].elevation[0] = 1 }, null],
  ['pedestrian forward: grade', c => { c.sections[0].elevation[1] = 2.6; c.sections[1].elevation = [2.6, 2.6]; c.sections[2].elevation[0] = 2.6 }, t => { t.limits.vehicleGrade = 0.2; t.limits.gradeBreak = 0.2; t.vehicle.groundClearance = 1 }]
]) test(reason, () => {
  const c = structuredClone(crossing), t = structuredClone(terrain)
  breakCrossing?.(c)
  breakTerrain?.(t)
  const found = analyse(c, t).errors
  assert.ok(found.some(e => e.includes(reason)), `expected "${reason}" in:\n${found.join('\n')}`)
})

test('parcel ground follows the road and drains to the street', () => {
  const lots = parcelGround(crossing, terrain)
  assert.deepEqual(lots.errors, [])
  assert.deepEqual(lots.parcels[0].corners, { '-34,9': 0.12, '-13,9': 0.75, '-34,22': 0.38, '-13,22': 1.01 })
  assert.deepEqual(lots.parcels.map(p => [p.min, p.max, p.steepest]), [[0.12, 1.01, '3.61%'], [0.12, 1.01, '3.61%']])
  const h = analyse(crossing, terrain).handoff.parcelGround
  assert.equal(h.drainToStreet, '2%')
  assert.equal(h.parcels.length, 2)
})

test('ground meets the walk edge without a step on both sides', () => {
  for (const x of [-36, -20, -8, 0, 8, 30]) assert.ok(Math.abs(groundAt(crossing, terrain, x, 6) - elevation(crossing.sections, x)) < 1e-12)
  assert.ok(Math.abs(groundAt(crossing, terrain, -20, -10) - (elevation(crossing.sections, -20) + 6 * 0.02)) < 1e-12)
  assert.equal(groundAt(crossing, terrain, 50, 10), null)
})

test('parcel findings: too steep, in the water, or past the profile', () => {
  const steep = { ...terrain, parcelGround: { drainToStreet: 0.05 } }
  assert.ok(analyse(crossing, steep).errors.some(e => /parcel 1 ground slopes 5\.83%/.test(e)))
  const wet = { ...crossing, parcels: [[-10, 9, 10, 22]] }
  assert.ok(parcelGround(wet, terrain).errors.includes('parcel 1 overlaps the water'))
  const far = { ...crossing, parcels: [[20, 9, 44, 22]] }
  assert.ok(parcelGround(far, terrain).errors.some(e => /past the road profile/.test(e)))
})

test('terrain files without parcel ground still check, with no parcel handoff', () => {
  const { parcelGround: _, ...old } = terrain
  const r = analyse(crossing, old)
  assert.deepEqual(r.errors, [])
  assert.equal(r.handoff.parcelGround, undefined)
})
