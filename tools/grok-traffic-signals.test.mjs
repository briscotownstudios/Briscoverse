import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createController, decideApproach, diagnose } from './grok-traffic-signals.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const clear = load('grok-signals.json')

test('clear signal fixture passes', () => {
  const result = diagnose(clear)
  assert.equal(result.ok, true)
  assert.deepEqual(result.findings, [])
  assert.ok(result.samples > 0)
  assert.match(result.scope, /not real playable game verification/)
})

test('controller shows red, yellow, green and all-red', () => {
  const ctl = createController(clear)
  const colors = new Set()
  let allRed = false
  for (let t = 0; t < ctl.cycle; t += 0.05) {
    const s = ctl.snapshot(t)
    colors.add(s.ew)
    if (s.id.startsWith('all_red') && s.ew === 'red' && s.ns === 'red') allRed = true
    assert.ok(!(s.ew === 'green' && s.ns === 'green'))
  }
  assert.deepEqual([...colors].sort(), ['green', 'red', 'yellow'])
  assert.equal(allRed, true)
})

test('green releases a stopped vehicle immediately', () => {
  const go = decideApproach({ signal: 'green', distanceToStop: 0, speed: 0, yellowCommitDistance: 8, safeStopDecel: 6 })
  assert.equal(go.release, true)
  assert.equal(go.stop, false)
})

test('yellow commits when close and stops when far', () => {
  const far = decideApproach({ signal: 'yellow', distanceToStop: 30, speed: 8, yellowCommitDistance: 8, safeStopDecel: 6 })
  const near = decideApproach({ signal: 'yellow', distanceToStop: 4, speed: 12, yellowCommitDistance: 8, safeStopDecel: 6 })
  assert.equal(far.action, 'safe_stop')
  assert.equal(near.action, 'commit')
})

test('latched fixture fails with coordinates and expected/actual', () => {
  const result = diagnose(load('grok-signals-latched.json'))
  assert.equal(result.ok, false)
  const hit = result.findings.find(f => f.code === 'latched_stop')
  assert.ok(hit)
  assert.equal(typeof hit.at.x, 'number')
  assert.equal(hit.expected.releaseOnGreen, true)
  assert.equal(hit.actual.releaseOnGreen, false)
})

test('conflict fixture fails lockout', () => {
  const result = diagnose(load('grok-signals-conflict.json'))
  assert.ok(result.findings.some(f => f.code === 'conflicting_phase'))
})

test('CLI pass and fail exits', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-traffic-signals.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0)
  assert.match(pass.stdout, /PASS synthetic traffic-signal controller/)
  const fail = spawnSync(process.execPath, ['tools/grok-traffic-signals.mjs', 'fixtures/grok-signals-latched.json'], { encoding: 'utf8', cwd: root })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /latched_stop/)
})
