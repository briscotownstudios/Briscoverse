import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose, diagnoseDayNight } from './grok-road-network.mjs'
import { openTerrain } from './grok-infrastructure-spec.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const clear = load('grok-network.json')

test('clear 15-section network is reachable by vehicle and walking', () => {
  const both = diagnoseDayNight(clear)
  assert.equal(both.ok, true, JSON.stringify({ day: both.day.findings, night: both.night.findings }))
  assert.equal(both.day.measurements.sections, 15)
  assert.equal(both.day.measurements.vehicleReachable, 15)
  assert.equal(both.day.measurements.walkReachable, 15)
  assert.equal(both.night.measurements.vehicleReachable, 15)
  assert.match(both.day.scope, /not real playable game verification/)
})

test('terrain adapter stays read-only', () => {
  const terrain = openTerrain(clear.terrain)
  assert.equal(terrain.elevationAt(48, 0), 0)
  assert.throws(() => openTerrain({ ...clear.terrain, readOnly: false }))
})

for (const [file, code] of [
  ['grok-network-disconnected.json', 'vehicle_unreachable'],
  ['grok-network-seam.json', 'lane_seam'],
  ['grok-network-water.json', 'unsafe_water_entry']
]) test('detects ' + code + ' in ' + file, () => {
  const result = diagnose(load(file), 'day')
  assert.equal(result.ok, false)
  const hit = result.findings.find(f => f.code === code)
  assert.ok(hit, JSON.stringify(result.findings))
  assert.equal(typeof hit.at.x, 'number')
  assert.ok(hit.expected !== undefined && hit.actual !== undefined)
})

test('water fixture also reports dock collision clearance', () => {
  const result = diagnose(load('grok-network-water.json'), 'day')
  assert.ok(result.findings.some(f => f.code === 'abutment_clearance'))
})

test('CLI day/night exits', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-road-network.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0, pass.stderr)
  assert.match(pass.stdout, /PASS synthetic 15-section network day/)
  assert.match(pass.stdout, /PASS synthetic 15-section network night/)
  const fail = spawnSync(process.execPath, ['tools/grok-road-network.mjs', 'fixtures/grok-network-disconnected.json'], { encoding: 'utf8', cwd: root })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /vehicle_unreachable/)
  assert.match(fail.stderr, /expected /)
  assert.match(fail.stderr, /actual /)
})
