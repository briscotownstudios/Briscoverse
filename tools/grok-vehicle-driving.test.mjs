import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPath, diagnose, simulateDrive } from './grok-vehicle-driving.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const clear = load('grok-drive.json')

test('clear loop path visits city, gate, bend and return', () => {
  const path = buildPath(clear)
  assert.ok(path.length > 100)
  assert.ok(path.some(p => p.leg === 'bend' && p.radius === 20))
})

test('clear continuous-throttle loop completes with no unexplained stops', () => {
  const result = diagnose(clear)
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.measurements.unexplainedStops, 0)
  assert.equal(result.measurements.completed, true)
  assert.ok(result.samples > 0)
  assert.match(result.scope, /not real playable game verification/)
})

test('healthy sim records a legitimate red-light stop then release', () => {
  const sim = simulateDrive(clear)
  assert.ok(sim.legitimateStops >= 1)
  assert.equal(sim.completed, true)
})

for (const [file, code] of [
  ['grok-drive-latched-red.json', 'latched_red'],
  ['grok-drive-barrier.json', 'invisible_barrier'],
  ['grok-drive-cart.json', 'cart_deadlock'],
  ['grok-drive-queue.json', 'queue_stall'],
  ['grok-drive-lane.json', 'lane_intrusion']
]) test('detects ' + code, () => {
  const result = diagnose(load(file))
  assert.equal(result.ok, false)
  const hit = result.findings.find(f => f.code === code)
  assert.ok(hit, JSON.stringify(result.findings))
  assert.equal(typeof hit.at.x, 'number')
  assert.ok(hit.expected !== undefined && hit.actual !== undefined)
})

test('CLI exits', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-vehicle-driving.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0, pass.stderr)
  const fail = spawnSync(process.execPath, ['tools/grok-vehicle-driving.mjs', 'fixtures/grok-drive-barrier.json'], { encoding: 'utf8', cwd: root })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /invisible_barrier/)
})
