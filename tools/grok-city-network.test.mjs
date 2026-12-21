import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose, diagnoseMatrix, simulateTraversal } from './grok-city-network.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const clear = load('grok-city.json')

test('district count is fixture-driven, not fixed at 15', () => {
  assert.equal(clear.districtCount, clear.districts.length)
  assert.notEqual(clear.districts.length, 15)
  const result = diagnose(clear, { mode: 'day', direction: 'forward' })
  assert.equal(result.measurements.districts, clear.districts.length)
})

test('day and night forward and reverse traversals pass', () => {
  const matrix = diagnoseMatrix(clear)
  assert.equal(matrix.ok, true, JSON.stringify(Object.fromEntries(Object.entries(matrix.runs).map(([k, r]) => [k, r.findings]))))
  for (const run of Object.values(matrix.runs)) {
    assert.ok(run.measurements.stops >= 1)
    assert.equal(run.measurements.releases, run.measurements.stops)
    assert.equal(run.measurements.failedRelease, false)
    assert.equal(run.measurements.throttle, 1)
    assert.ok(run.measurements.minCartClearance >= clear.limits.minCartClearance)
    assert.match(run.scope, /not real playable game verification/)
  }
})

test('accelerator stays held across stop and release', () => {
  const trip = simulateTraversal(clear, 'forward')
  assert.equal(trip.throttleHeld, true)
  assert.ok(trip.stops.length >= 1)
  assert.equal(trip.releases.length, trip.stops.length)
  assert.equal(trip.stops[0].throttle, 1)
  assert.equal(trip.releases[0].throttle, 1)
})

for (const [file, code] of [
  ['grok-city-disconnect.json', 'district_unreachable'],
  ['grok-city-scale.json', 'interface_scale'],
  ['grok-city-release.json', 'failed_release'],
  ['grok-city-cart.json', 'cart_clearance'],
  ['grok-city-water.json', 'road_water']
]) test('detects ' + code, () => {
  const result = diagnose(load(file), { mode: 'day', direction: 'forward' })
  assert.equal(result.ok, false)
  const hit = result.findings.find(f => f.code === code)
  assert.ok(hit, JSON.stringify(result.findings))
  assert.equal(typeof hit.at.x, 'number')
  assert.ok(hit.expected !== undefined && hit.actual !== undefined)
})

test('CLI exits 0 on the clear city and 1 on a broken fixture', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-city-network.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0, pass.stderr)
  assert.match(pass.stdout, /PASS synthetic city day_forward/)
  assert.match(pass.stdout, /PASS synthetic city night_reverse/)
  const fail = spawnSync(process.execPath, ['tools/grok-city-network.mjs', 'fixtures/grok-city-release.json'], { encoding: 'utf8', cwd: root })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /failed_release/)
  assert.match(fail.stderr, /expected /)
  assert.match(fail.stderr, /actual /)
})
