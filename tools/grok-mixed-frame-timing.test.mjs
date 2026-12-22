import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose } from './grok-mixed-frame-timing.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))

test('mixed-frame fixture passes with measured bar and cart results', () => {
  const result = diagnose(load('grok-mixed-frame.json'))
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.ok(result.measurements.frameCount > 0)
  assert.equal(result.measurements.maxFrameDeltaMs, 1800)
  assert.equal(result.measurements.barsReleased, result.measurements.stopBars)
  assert.ok(result.measurements.minCartClearance >= 1.2)
  assert.ok(result.measurements.bars.every(b => b.released))
  assert.match(result.scope, /not real playable game verification/)
})

test('stall fixture fails release with coordinates and expected/actual', () => {
  const result = diagnose(load('grok-mixed-frame-stall.json'))
  assert.equal(result.ok, false)
  const hit = result.findings.find(f => f.code === 'mixed_frame_release' || f.code === 'mixed_frame_skip')
  assert.ok(hit, JSON.stringify(result.findings))
  assert.equal(typeof hit.at.x, 'number')
  assert.ok(hit.expected !== undefined && hit.actual !== undefined)
  assert.equal(result.measurements.maxFrameDeltaMs, 1800)
})

test('CLI exits', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-mixed-frame-timing.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0, pass.stderr)
  assert.match(pass.stdout, /PASS synthetic mixed-frame timing/)
  assert.match(pass.stdout, /maxFrameDeltaMs: 1800/)
  const fail = spawnSync(process.execPath, ['tools/grok-mixed-frame-timing.mjs', 'fixtures/grok-mixed-frame-stall.json'], { encoding: 'utf8', cwd: root })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /expected /)
  assert.match(fail.stderr, /actual /)
})
