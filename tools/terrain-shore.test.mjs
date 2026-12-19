import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { analyse, groundAt, resolution, section, svg, validate } from './terrain-shore.mjs'

const fixture = () => JSON.parse(readFileSync(new URL('../fixtures/shore.json', import.meta.url), 'utf8'))
const row = (r, id) => r.segments.find(s => s.id === id)
const failing = r => Object.keys(r.checks).filter(k => r.checks[k])

test('synthetic island shoreline passes every check', () => {
  const r = analyse(fixture())
  assert.deepEqual(r.errors, [])
  assert.ok(r.closed && r.simple)
  assert.equal(r.perimeter, 420)
  assert.equal(r.area, 10800)
  assert.equal(r.camera.flickerFreeTo, 289.6)
  assert.deepEqual(r.segments.map(s => [s.id, s.type, s.waterline]), [['south beach', 'beach', 0], ['southeast bank', 'bank', 0], ['northeast quay', 'quay', 0], ['north bank', 'bank', 0], ['west bank', 'bank', 0]])
  assert.equal(row(r, 'south beach').freeboard, undefined, 'beaches are exempt from freeboard')
  assert.deepEqual(r.segments.filter(s => s.type !== 'beach').map(s => s.freeboard), [1.5, 1.5, 1.5, 1.5])
  assert.deepEqual(r.segments.map(s => s.sheetEdge.tuckedBy), [0.025, 0.25, 1.5, 0.25, 0.25])
  assert.ok(r.segments.every(s => s.leak.width === 0))
})

test('depth resolution follows d²/(near·2^bits) and sets each segment band', () => {
  const site = fixture(), c = site.camera
  for (const d of c.viewDistances) assert.ok(Math.abs(resolution(c, d) / (d * d / (c.near * 2 ** c.depthBits)) - 1) < 1e-4)
  const r = analyse(site)
  assert.deepEqual(row(r, 'south beach').flicker.bands.map(b => b.band), [0.045, 0.179, 0.715, 1.454])
  assert.deepEqual(row(r, 'west bank').flicker.bands.map(b => b.band), [0.018, 0.072, 0.286, 1.144])
  assert.equal(row(r, 'west bank').flicker.flickerFreeTo, 373.9)
  const quay = row(r, 'northeast quay').flicker
  assert.deepEqual(quay.bands.map(b => b.band), [0, 0, 0, 0])
  assert.equal(quay.flickerFreeTo, 2000, 'a quay wall never meets the water at a shallow angle')
  // The quay section: bed up to the wall foot, a vertical wall, then the deck.
  const q = section(site, 'quay')
  assert.deepEqual(q, [[-20, -5], [0, -3], [0, 1.5]])
  assert.equal(groundAt(q, -10), -4)
  assert.equal(groundAt(q, 0), 1.5)
})

test('handoff carries typed segments, the setback line and beach extents', () => {
  const { handoff: h } = analyse(fixture())
  assert.deepEqual(h.segments.map(s => s.type), ['beach', 'bank', 'quay', 'bank', 'bank'])
  assert.deepEqual(h.segments.map(s => s.landward), [[0, 1], [-0.8, 0.6], [-0.8, -0.6], [0, -1], [1, 0]])
  assert.deepEqual(h.setback, { distance: 4, folded: false, line: [[-56, -36], [58, -36], [85, 0], [58, 36], [-56, 36]] })
  assert.deepEqual(h.beaches, [{ id: 'south beach', from: [-60, -40], to: [60, -40], width: 30, slope: '1:20', heights: [0, 1.5], extent: [[-60, -40], [60, -40], [60, -10], [-60, -10]] }])
  const quay = h.segments.find(s => s.type === 'quay')
  assert.deepEqual([quay.deck, quay.wallFoot, quay.depthAtWall], [1.5, -3, 3])
})

test('a lake sets back outward, and winding order does not matter', () => {
  const lake = { ...fixture(), body: 'lake' }, r = analyse(lake)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.handoff.setback.line, [[-64, -44], [62, -44], [95, 0], [62, 44], [-64, 44]])
  const site = fixture(), reversed = { ...site, shoreline: site.shoreline.map(s => ({ ...s, from: s.to, to: s.from })).reverse() }
  const back = analyse(reversed), key = line => line.map(p => p.join()).sort()
  assert.deepEqual(back.errors, [])
  assert.deepEqual(key(back.handoff.setback.line), key(analyse(site).handoff.setback.line))
})

// One deliberately broken variant per check; only that check may fail,
// except that a raised water level also floats the beach's sheet edge.
for (const [name, checks, text, breakIt] of [
  ['closure: a gap between segments', ['closure'], 'close the 0.5 m gap between southeast bank, ending at (90, 0.5), and northeast quay, starting at (90, 0)', s => { s.shoreline[1].to = [90, 0.5] }],
  ['simplicity: the shoreline crosses itself', ['closure'], 'south beach and northeast quay cross at (16.67, -40)', s => { s.shoreline[2].to = [-20, -60]; s.shoreline[3].from = [-20, -60] }],
  ['slopes: a beach too steep to walk', ['slopes'], 'south beach slope 1:10 is steeper than the 1:12 walkable limit: widen it from 15 m to at least 18.01 m, keeping its top 1.5 m above the water', s => { s.profiles.beach.slope = 0.1 }],
  ['slopes: a bank too steep', ['slopes'], 'west bank slope 1:0.67 is steeper than the 1:1 limit: widen it from 1 m to at least 1.5 m', s => { s.profiles.bank.slope = 1.5 }],
  ['slopes: a quay deck too low', ['slopes'], 'raise northeast quay deck from 0.8 m to at least 1 m above the water (+0.2 m)', s => { s.profiles.quay.deck = 0.8 }],
  ['freeboard: banks too low at the setback', ['freeboard'], 'north bank stands 0.4 m above the water at the 4 m setback, under the 0.5 m freeboard: steepen it from 1:10 to at least 1:8, or move the setback inland from 4 m to at least 5 m', s => { s.profiles.bank.slope = 0.1 }],
  ['freeboard: a setback too wide for the island', ['freeboard'], 'the 50 m setback line folds over itself', s => { s.setback = 50 }],
  ['flicker: a near plane too close', ['flicker'], 'south beach: land and water flicker across a 1.692 m band at 200 m, over 1 m (flicker-free only to 129.5 m): raise the near plane from 0.02 m to at least 0.048 m', s => { s.camera.near = 0.02 }],
  ['edge: a sheet that stops short of the shore', ['edge'], 'northeast quay: the water sheet\'s edge floats 3.1 m above the ground 1 m short of the shoreline: extend sheetOverlap from -1 m to at least 0 m', s => { s.sheetOverlap = -1 }],
  ['leak: water raised over the beach', ['edge', 'leak'], 'south beach: water shows 0.5 m onto the land, up to 0.2 m deep: raise the ground there by at least 0.2 m, or move the shoreline 4 m inland to the waterline', s => { s.waterLevel = 0.2 }]
]) test(name, () => {
  const site = fixture()
  breakIt(site)
  const r = analyse(site)
  assert.ok(r.errors.includes(text) || r.errors.some(e => e.startsWith(text)), `expected "${text}" in:\n${r.errors.join('\n')}`)
  assert.deepEqual(failing(r), checks)
})

test('missing or invalid fields are rejected, not passed', () => {
  assert.throws(() => validate({ version: 1, unit: 'm' }), /missing waterLevel, sheetOverlap, setback/)
  const s = fixture(); delete s.limits.flickerBand
  assert.throws(() => analyse(s), /missing limits\.flickerBand/)
  const t = fixture(); t.shoreline[2].type = 'pier'
  assert.throws(() => analyse(t), /northeast quay\.type/)
  const u = fixture(); delete u.profiles.quay
  assert.throws(() => analyse(u), /profiles\.quay\.deck, profiles\.quay\.foot/)
  const v = fixture(); v.camera.requiredView = 5000
  assert.throws(() => analyse(v), /view distance 5000 m lies outside the near and far planes/)
})

test('heights are absolute: shifting land and water together changes no result', () => {
  const site = fixture(), raised = fixture()
  raised.waterLevel += 10; raised.bed.floor += 10
  for (const p of Object.values(raised.profiles)) for (const k of ['edge', 'top', 'deck', 'foot']) if (k in p) p[k] += 10
  const a = analyse(site), b = analyse(raised)
  assert.deepEqual(b.errors, [])
  assert.deepEqual(b.segments, a.segments)
  assert.equal(b.handoff.segments[2].deck, 11.5)
})

test('the view shows the plan, each cross-section and the result', () => {
  const site = fixture(), out = svg(site, analyse(site))
  assert.match(out, /^<svg/)
  assert.match(out, /<\/svg>$/)
  assert.match(out, /PASS/)
  assert.match(out, /4 m setback/)
  for (const t of ['beach section', 'bank section', 'quay section', 'south beach', 'northeast quay']) assert.ok(out.includes(t), t)
})

test('command line: pass 0, findings 1, bad input 2, with --json and --svg', () => {
  const tool = fileURLToPath(new URL('./terrain-shore.mjs', import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'briscoverse-'))
  const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' })
  const ok = run()
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /^PASS synthetic shoreline/)
  const short = fixture(); short.sheetOverlap = -1
  writeFileSync(join(dir, 'short.json'), JSON.stringify(short))
  const failed = run(join(dir, 'short.json'))
  assert.equal(failed.status, 1)
  assert.match(failed.stdout, /extend sheetOverlap/)
  const missing = fixture(); delete missing.camera
  writeFileSync(join(dir, 'missing.json'), JSON.stringify(missing))
  const bad = run(join(dir, 'missing.json'))
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /missing camera\.near/)
  assert.equal(run(fileURLToPath(new URL('../fixtures/README.md', import.meta.url))).status, 2)
  const json = run('--json', '--svg', join(dir, 'shore.svg'))
  assert.equal(json.status, 0)
  assert.equal(JSON.parse(json.stdout).handoff.setback.line.length, 5)
  assert.match(readFileSync(join(dir, 'shore.svg'), 'utf8'), /^<svg/)
})
