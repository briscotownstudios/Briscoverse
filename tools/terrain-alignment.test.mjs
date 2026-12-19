import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { analyse, design, ground, profile, requiredLength, stations, svg, validate } from './terrain-alignment.mjs'

const fixture = () => JSON.parse(readFileSync(new URL('../fixtures/alignment.json', import.meta.url), 'utf8'))
const withRoad = (alignment, change = s => s) => { const s = fixture(); s.road.alignment = alignment; return change(s) }
const has = (r, text) => r.errors.some(e => e.includes(text))

test('synthetic curved approach passes and holds the crest', () => {
  const r = analyse(fixture())
  assert.deepEqual(r.errors, [])
  assert.equal(r.crest.road, 12)
  assert.ok(r.length >= r.required)
  assert.ok(parseFloat(r.steepest.grade) <= 8)
  assert.ok(r.minRadius.radius >= 12)
  assert.ok(parseFloat(r.tieIns.start) <= 0.5 && parseFloat(r.tieIns.crest) <= 0.5, 'joins both datums level')
})

test('ground and profile meet their datums exactly', () => {
  const { hill } = fixture()
  assert.equal(ground(hill, -5), 0)
  assert.equal(ground(hill, 48), 6)
  assert.equal(ground(hill, 200), 12)
  assert.equal(profile(0, 154, 0, 12, 4, 4), 0)
  assert.equal(profile(154, 154, 0, 12, 4, 4), 12)
  for (let s = 1; s <= 154; s++) assert.ok(profile(s, 154, 0, 12, 4, 4) >= profile(s - 1, 154, 0, 12, 4, 4))
})

test('required length counts the toe and cap curves', () => {
  assert.equal(requiredLength(12, 0.08, 4, 4), 154)
  assert.equal(requiredLength(12, 0.10, 4, 4), 124)
})

test('a straight climb fails on grade and says lengthen, keeping the crest', () => {
  const r = analyse(withRoad({ type: 'straight' }))
  assert.equal(r.steepest.grade, '13.04%')
  assert.ok(has(r, 'lengthen the road from 96 m to at least 154 m (+58 m), keeping the crest'))
  assert.ok(r.errors.every(e => !/lower/.test(e)))
  assert.equal(r.crest.road, 12)
})

test('a curve swung into a keep-out parcel fails', () => {
  const r = analyse(withRoad({ type: 'bend', bends: 1, swing: 57 }))
  assert.ok(has(r, 'road crosses keep-out "west parcel"'))
})

test('tight bends fail the curve radius', () => {
  const r = analyse(withRoad({ type: 'bend', bends: 3, swing: 19 }))
  assert.ok(has(r, 'curve radius'))
  assert.ok(r.minRadius.radius < 12)
})

test('a narrow corridor fails', () => {
  const r = analyse(withRoad({ type: 'bend', bends: 1, swing: -57 }, s => { s.corridor = [-20, 40]; return s }))
  assert.ok(has(r, 'road edge leaves the corridor'))
})

test('cut and fill beyond the limit call for a wall or bench', () => {
  const r = analyse(withRoad({ type: 'bend', bends: 1, swing: -57 }, s => { s.limits.maxCutFill = 0.5; return s }))
  assert.ok(has(r, 'retaining wall or wider bench'))
  assert.ok(r.cut.depth > 0.5 && r.fill.depth > 0.5)
})

test('a short toe curve fails the grade-change rate', () => {
  const r = analyse(withRoad({ type: 'bend', bends: 1, swing: -57 }, s => { s.road.toe = 1; return s }))
  assert.ok(has(r, 'per metre'))
})

test('travel both ways climbs and descends exactly the rise', () => {
  const r = analyse(fixture())
  assert.deepEqual(r.trips.map(t => [t.direction, t.climb, t.descent]), [['up', 12, 0], ['down', 0, 12]])
})

test('a polyline alignment matches the same straight road', () => {
  const a = stations(withRoad({ type: 'straight' }).road), b = stations(withRoad({ type: 'points', points: [[0, 0], [0, 40], [0, 96]] }).road)
  assert.equal(Math.round(a.length * 1000), Math.round(b.length * 1000))
  assert.equal(a.points.length, b.points.length)
})

test('design finds a passing curve at the site grade and holds the crest', () => {
  const d = design(fixture())
  assert.equal(d.required, 154)
  assert.ok(d.candidates[0].passes)
  assert.equal(d.candidates[0].bends, 1)
  assert.ok(d.candidates[0].swing < 0, 'swings away from the west parcel')
  for (const c of d.candidates) assert.ok(c.length >= d.required)
})

test('design at 10% needs a 124 m road and a shallower swing', () => {
  const d = design(fixture(), 0.10)
  assert.equal(d.required, 124)
  const one = d.candidates.find(c => c.passes && c.bends === 1)
  assert.ok(Math.abs(Math.abs(one.swing) - 36.4) < 0.2)
  assert.ok(one.minRadius > 25)
})

test('missing fields are rejected, not passed', () => {
  assert.throws(() => validate({ hill: {} }), /missing hill.foot/)
  const s = fixture(); delete s.limits.gradeChange
  assert.throws(() => analyse(s), /limits.gradeChange/)
})

test('the view shows the plan, profile and result', () => {
  const site = fixture(), out = svg(site, analyse(site))
  assert.match(out, /^<svg/)
  assert.match(out, /PASS/)
  assert.match(out, /steepest 7\.98%/)
  assert.match(out, /west parcel/)
})

test('command line exit codes: pass 0, findings 1, bad input 2', () => {
  const tool = fileURLToPath(new URL('./terrain-alignment.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' })
  assert.equal(run().status, 0)
  const file = join(mkdtempSync(join(tmpdir(), 'briscoverse-')), 'straight.json')
  writeFileSync(file, JSON.stringify(withRoad({ type: 'straight' })))
  const failed = run(file)
  assert.equal(failed.status, 1)
  assert.match(failed.stdout, /keeping the crest/)
  assert.equal(run(fileURLToPath(new URL('../fixtures/README.md', import.meta.url))).status, 2)
  assert.match(run('--design').stdout, /PASS 1 bend/)
})
