import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { analyse, centreline, equilibriumCant, minRadius, minTransition, minVerticalRadius, railAt, supportedSpeed, svg, validate, verticalCurves } from './terrain-rail.mjs'

const fixture = () => JSON.parse(readFileSync(new URL('../fixtures/rail.json', import.meta.url), 'utf8'))
const broken = change => { const l = fixture(); change(l); return analyse(l) }
const has = (r, text) => r.errors.some(e => e.includes(text))
const near = (a, b, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)

test('synthetic high-speed line passes at 300 km/h', () => {
  const r = analyse(fixture())
  assert.deepEqual(r.errors, [])
  assert.equal(r.length, 13200)
  assert.equal(r.radius.min, 4088.4)
  assert.equal(r.radius.tightest, 5000)
  assert.equal(r.grades.steepest, '1.5%')
  assert.deepEqual(r.stations.map(s => [s.name, s.steepest, s.radius]), [['West', '0%', null], ['East', '0%', null]])
  assert.deepEqual([r.earthworks.viaducts, r.earthworks.tunnels], [1, 1])
  assert.deepEqual(r.keepOut.map(k => [k.name, k.clearance]), [['town', 40], ['lake', 122]])
})

test('radius formula R_min = V² / (127 · (E + I) / C) and the other design formulas', () => {
  near(minRadius(300, 160, 100, 1500), 4088.4, 0.05)
  near(supportedSpeed(minRadius(300, 160, 100, 1500), 160, 100, 1500), 300, 1e-9)
  near(supportedSpeed(3000, 160, 100, 1500), 256.98)
  near(equilibriumCant(300, 5000, 1500), 212.6, 0.05)
  // Reading cant over 1000 mm instead of the 1500 mm rail centres gives a radius two-thirds as large.
  near(minRadius(300, 160, 100, 1000), 2725.6, 0.05)
  near(minTransition(300, 160, 52.6, 50, 60), 266.67)
  near(minVerticalRadius(300, 0.25), 27777.8, 0.05)
})

test('plan: arcs and clothoid transitions land where the geometry says', () => {
  const arc = centreline({ start: [0, 0], heading: 0, elements: [{ type: 'curve', turn: 'left', radius: 5000, length: 1000, transition: 0, cant: 0 }] }).at(-1)
  near(arc.x, 5000 * Math.sin(0.2), 1e-4)
  near(arc.z, 5000 * (1 - Math.cos(0.2)), 1e-4)
  const pts = analyse(fixture()).handoff.centreline, at = s => pts.find(p => p.s === s)
  // End of a 300 m clothoid into R 5000: x = L − L³/(40R²), z = L²/(6R).
  near(at(3300).x - 3000, 300 - 300 ** 3 / (40 * 5000 ** 2))
  near(at(3300).z, 300 ** 2 / (6 * 5000))
  near(at(4600).heading, (1000 + 300) / 5000 * 180 / Math.PI)
  assert.equal(at(13200).heading, 0)
})

test('profile: parabolic vertical curves keep the grades either side exact', () => {
  const { profile } = fixture(), curves = verticalCurves(profile)
  assert.deepEqual(railAt(profile, curves, 1850), { y: 101, grade: 0 })
  assert.deepEqual(railAt(profile, curves, 2000), { y: 100.625, grade: -0.005 })
  assert.deepEqual(railAt(profile, curves, 2150), { y: 99.5, grade: -0.01 })
  assert.deepEqual(railAt(profile, curves, 13200), { y: 101, grade: 0 })
  for (let s = 1; s <= 13200; s++) assert.ok(Math.abs(railAt(profile, curves, s).grade - railAt(profile, curves, s - 1).grade) < 1e-4, `grade jumps at s=${s}`)
})

test('a grade over the ruling grade says how far to lengthen it', () => {
  const r = broken(l => { l.profile[5].y = 161 })
  assert.ok(has(r, 'grade 3% from s=7600 to s=9600 m exceeds the 2.5% ruling grade: lengthen it from 2000 m to at least 2400 m (+400 m), keeping both levels'))
})

test('a station on a vertical curve fails the level check and says where to move the curve', () => {
  const r = broken(l => { l.stations[0].at = 1700 })
  assert.ok(has(r, 'station West is on a -0.5% grade'))
  assert.ok(has(r, 'from s=1400 to s=2000 m (platform plus 100 m each end): move the vertical curve at PVI s=2000 m at least 150 m later'))
})

test('a tight curve gives the speed it supports and the radius needed', () => {
  const r = broken(l => { l.plan.elements[1].radius = 3000 })
  assert.deepEqual(r.errors, ['curve 1 (s=3000–4600 m) radius 3000 m is under 4089 m for 300 km/h: it supports 256 km/h at 160 mm cant and 100 mm deficiency; ease it to at least 4089 m'])
})

test('cant above the maximum, or too little cant for the deficiency, fails', () => {
  assert.ok(has(broken(l => { l.plan.elements[1].cant = 180 }), 'cant 180 mm exceeds 160 mm'))
  assert.ok(has(broken(l => { l.plan.elements[1].cant = 100 }), 'runs 112.6 mm cant deficiency at 300 km/h, over 100 mm: raise the cant from 100 mm to at least 113 mm'))
})

test('a short transition says how far to lengthen it', () => {
  // The last tangent grows by 200 m so the plan still meets the profile's end.
  const r = broken(l => { l.plan.elements[3].transition = 200; l.plan.elements[4].length = 3200 })
  assert.deepEqual(r.errors, ['lengthen the transitions of curve 2 (s=8600–10000 m) from 200 m to at least 267 m for its 160 mm cant at 300 km/h'])
})

test('vertical curves: too sharp for comfort, or overlapping, fail', () => {
  assert.ok(has(broken(l => { l.profile[2].radius = 20000 }), 'sag curve at PVI s=4500 m has radius 20000 m (K 200), under 27778 m for 300 km/h at 0.25 m/s²: lengthen it from 400 m to at least 555.6 m'))
  assert.ok(has(broken(l => { l.profile[3].radius = 90000; l.profile[4].radius = 90000 }), 'vertical curves at PVI s=7000 and s=7600 m overlap by 525 m'))
})

test('a platform on a curve fails the station plan check', () => {
  // A gentle S of 8000 m curves through the West platform, back on line by s=1900.
  const r = broken(l => l.plan.elements.splice(0, 1, { type: 'tangent', length: 700 },
    { type: 'curve', turn: 'left', radius: 8000, length: 200, transition: 200, cant: 100 }, { type: 'curve', turn: 'right', radius: 8000, length: 200, transition: 200, cant: 100 }, { type: 'tangent', length: 1100 }))
  assert.deepEqual(r.errors, ['platform of station West is on a 8000 m radius at s=900 m: put it on tangent track or a radius of at least 10000 m'])
})

test('earthworks beyond the limits become counted viaducts and tunnels, not failures', () => {
  const base = analyse(fixture()).handoff
  assert.deepEqual(base.viaducts.map(v => [v.from, v.to, v.maxHeight]), [[3798.4, 5269.2, 17.52]])
  assert.deepEqual(base.tunnels.map(t => [t.from, t.to, t.maxDepth]), [[9237.5, 10176.6, 22.5]])
  const r = broken(l => { l.limits.maxFill = 5; l.limits.maxCut = 5 })
  assert.deepEqual(r.errors, [])
  assert.deepEqual([r.earthworks.viaducts, r.earthworks.tunnels], [3, 2])
  assert.ok(r.earthworks.maxFill <= 5 && r.earthworks.maxCut <= 5)
  for (const p of r.handoff.centreline) if (p.on === 'earthworks') assert.ok(p.height <= 5 + 1e-9 && -p.height <= 5 + 1e-9)
})

test('corridor: entering or crossing a keep-out fails, with the shift needed', () => {
  assert.deepEqual(broken(l => { l.corridor.width = 160 }).errors, ['corridor enters keep-out "town" by 20 m from s=340 to s=1660 m: shift the alignment at least 20 m away from it'])
  const r = broken(l => { l.keepOut.push({ name: 'farm', polygon: [[6000, -100], [6400, -100], [6400, 900], [6000, 900]] }) })
  assert.ok(has(r, 'the line crosses keep-out "farm" from s=6040 to s=6520 m: reroute around it'))
  assert.deepEqual(r.handoff.keepOutConflicts.map(c => [c.name, c.from, c.to, c.depth]), [['farm', 6040, 6520, 20]])
})

test('a structure gauge wider than the corridor fails', () => {
  assert.deepEqual(broken(l => { l.corridor.gaugeHalfWidth = 25 }).errors, ['structure gauge half-width 25 m does not fit the 40 m corridor: widen it to at least 50 m'])
})

test('handoff: 20 m centreline with levels, station boxes, structures and conflicts', () => {
  const h = analyse(fixture()).handoff
  assert.equal(h.owner, 'terrain')
  assert.equal(h.centreline.length, 661)
  h.centreline.forEach((p, i) => { assert.equal(p.s, i * 20); assert.deepEqual(Object.keys(p), ['s', 'x', 'z', 'heading', 'ground', 'rail', 'height', 'on']) })
  assert.deepEqual(h.centreline[0], { s: 0, x: 0, z: 0, heading: 0, ground: 100, rail: 101, height: 1, on: 'earthworks' })
  assert.deepEqual(h.stations[0], { name: 'West', from: 800, to: 1200, rail: 101, heading: 0, corners: [[800, 20], [1200, 20], [1200, -20], [800, -20]] })
  assert.equal(h.stations[1].rail, 101)
  assert.ok(h.centreline.filter(p => p.on === 'viaduct').every(p => p.height > 12))
  assert.ok(h.centreline.filter(p => p.on === 'tunnel').every(p => -p.height > 15))
  assert.deepEqual(h.keepOutConflicts, [])
})

test('missing or inconsistent input is rejected, not passed', () => {
  assert.throws(() => validate({ version: 1, unit: 'm', design: {} }), /missing design.speed/)
  assert.throws(() => validate({ ...fixture(), unit: 'ft' }), /version 1 in metres/)
  const l = fixture(); delete l.limits.cantRate
  assert.throws(() => analyse(l), /limits.cantRate/)
  assert.throws(() => broken(l => { l.plan.elements[0].length = 2000 }), /profile must run from s=0 to the plan length, s=12200 m/)
  assert.throws(() => broken(l => { l.plan.elements[1].turn = 'up' }), /plan.elements\[1\]/)
  assert.throws(() => broken(l => { delete l.profile[3].radius }), /profile\[3\] needs a vertical curve radius/)
})

test('the view shows the plan, profile, structures and result', () => {
  const l = fixture(), out = svg(l, analyse(l))
  assert.match(out, /^<svg/)
  assert.match(out, /PASS/)
  assert.match(out, /viaduct 1470\.8 m/)
  assert.match(out, /tunnel 939\.1 m/)
  assert.match(out, /town/)
  assert.match(out, /West/)
})

test('command line exit codes: pass 0, findings 1, bad input 2', () => {
  const tool = fileURLToPath(new URL('./terrain-rail.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' })
  const dir = mkdtempSync(join(tmpdir(), 'briscoverse-')), view = join(dir, 'rail.svg'), file = join(dir, 'tight.json')
  const ok = run('--svg', view)
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /^PASS synthetic rail alignment/)
  assert.match(readFileSync(view, 'utf8'), /^<svg/)
  assert.equal(JSON.parse(run('--json').stdout).handoff.centreline.length, 661)
  const l = fixture(); l.plan.elements[1].radius = 3000
  writeFileSync(file, JSON.stringify(l))
  const failed = run(file)
  assert.equal(failed.status, 1)
  assert.match(failed.stdout, /supports 256 km\/h/)
  assert.equal(run(fileURLToPath(new URL('../fixtures/README.md', import.meta.url))).status, 2)
  assert.equal(run(join(dir, 'missing.json')).status, 2)
})
