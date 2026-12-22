import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runRegression, walkRoute } from './grok-regression.mjs'
import { diagnose as diagnoseDrive } from './grok-vehicle-driving.mjs'
import { diagnose as diagnoseInfra } from './grok-infrastructure-spec.mjs'
import { diagnose as diagnoseNetwork } from './grok-road-network.mjs'
import { diagnose as diagnoseCity } from './grok-city-network.mjs'
import { diagnose as diagnoseMixed } from './grok-mixed-frame-timing.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))

test('day and night driving and walking regression passes', () => {
  const result = runRegression()
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.measurements.drive_day, true)
  assert.equal(result.measurements.drive_night, true)
  assert.equal(result.measurements.walk_day, true)
  assert.equal(result.measurements.walk_night, true)
  assert.equal(result.measurements.network_day, true)
  assert.equal(result.measurements.network_night, true)
  assert.equal(result.measurements.city_day_forward, true)
  assert.equal(result.measurements.city_day_reverse, true)
  assert.equal(result.measurements.city_night_forward, true)
  assert.equal(result.measurements.city_night_reverse, true)
  assert.equal(result.measurements.mixed_frame, true)
  assert.equal(result.measurements.passed, result.measurements.checks)
  assert.ok(result.samples > 0)
  assert.match(result.scope, /not real playable game verification/)
})

test('walking route covers city, bridge, Stone Field, pier and dock', () => {
  const walked = walkRoute(load('grok-infrastructure.json'), 'night')
  assert.deepEqual(walked.findings, [])
  for (const id of ['city', 'bridge', 'stone-field', 'pier', 'dock']) {
    assert.ok(walked.legs.includes(id))
  }
})

test('night walk fails when streetlights stay dark', () => {
  const walked = walkRoute(load('grok-infra-night-lights.json'), 'night')
  assert.ok(walked.findings.some(f => f.code === 'night_walk_visibility'))
})

for (const [file, code] of [
  ['grok-drive-latched-red.json', 'latched_red'],
  ['grok-drive-barrier.json', 'invisible_barrier'],
  ['grok-drive-cart.json', 'cart_deadlock'],
  ['grok-drive-queue.json', 'queue_stall'],
  ['grok-drive-lane.json', 'lane_intrusion']
]) test('regression detectors catch ' + code, () => {
  const result = diagnoseDrive(load(file))
  assert.ok(result.findings.some(f => f.code === code), JSON.stringify(result.findings))
})

for (const [file, mode, code] of [
  ['grok-infra-dup-crossing.json', 'day', 'stone_field_count'],
  ['grok-infra-pier-after-bridge.json', 'day', 'pier_branch_order'],
  ['grok-infra-missing-deck.json', 'day', 'deck_buildings'],
  ['grok-infra-night-lights.json', 'night', 'night_light']
]) test('structural detector catches ' + code, () => {
  const result = diagnoseInfra(load(file), mode)
  assert.ok(result.findings.some(f => f.code === code), JSON.stringify(result.findings))
})

for (const [file, code] of [
  ['grok-network-disconnected.json', 'vehicle_unreachable'],
  ['grok-network-seam.json', 'lane_seam'],
  ['grok-network-water.json', 'unsafe_water_entry']
]) test('network detector catches ' + code, () => {
  const result = diagnoseNetwork(load(file), 'day')
  assert.ok(result.findings.some(f => f.code === code), JSON.stringify(result.findings))
})

for (const [file, code] of [
  ['grok-city-disconnect.json', 'district_unreachable'],
  ['grok-city-scale.json', 'interface_scale'],
  ['grok-city-release.json', 'failed_release'],
  ['grok-city-cart.json', 'cart_clearance'],
  ['grok-city-water.json', 'road_water'],
  ['grok-city-reverse-red.json', 'skipped_stop_bar']
]) test('city detector catches ' + code, () => {
  const result = diagnoseCity(load(file), { mode: 'night', direction: file.includes('reverse-red') ? 'reverse' : 'reverse' })
  assert.ok(result.findings.some(f => f.code === code), JSON.stringify(result.findings))
})

test('mixed-frame stall is detected', () => {
  const result = diagnoseMixed(load('grok-mixed-frame-stall.json'))
  assert.equal(result.ok, false)
  assert.ok(result.findings.some(f => f.code === 'mixed_frame_release' || f.code === 'mixed_frame_skip'))
})

test('CLI regression exits 0', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-regression.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0, pass.stderr)
  assert.match(pass.stdout, /PASS synthetic day\/night driving and walking regression/)
  assert.match(pass.stdout, /drive_day: true/)
  assert.match(pass.stdout, /walk_night: true/)
  assert.match(pass.stdout, /network_day: true/)
  assert.match(pass.stdout, /network_night: true/)
  assert.match(pass.stdout, /city_day_forward: true/)
  assert.match(pass.stdout, /city_night_reverse: true/)
  assert.match(pass.stdout, /mixed_frame: true/)
})
