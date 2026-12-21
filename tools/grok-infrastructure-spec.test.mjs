import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose, diagnoseDayNight, openTerrain } from './grok-infrastructure-spec.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const clear = load('grok-infrastructure.json')

test('terrain interface is read-only and samples elevation', () => {
  const terrain = openTerrain(clear.terrain)
  assert.equal(terrain.elevationAt(48, 0), 0.84)
  assert.throws(() => openTerrain({ ...clear.terrain, readOnly: false }))
})

test('clear infrastructure passes day and night', () => {
  const both = diagnoseDayNight(clear)
  assert.equal(both.ok, true, JSON.stringify({ day: both.day.findings, night: both.night.findings }))
  assert.equal(both.day.measurements.stoneFieldCrossings, 1)
  assert.equal(both.night.measurements.nightLightsOn, true)
})

for (const [file, code] of [
  ['grok-infra-dup-crossing.json', 'stone_field_count'],
  ['grok-infra-pier-after-bridge.json', 'pier_branch_order'],
  ['grok-infra-missing-deck.json', 'deck_buildings'],
  ['grok-infra-night-lights.json', 'night_light']
]) test('detects ' + code, () => {
  const mode = code === 'night_light' ? 'night' : 'day'
  const result = diagnose(load(file), mode)
  assert.equal(result.ok, false)
  const hit = result.findings.find(f => f.code === code)
  assert.ok(hit, JSON.stringify(result.findings))
  assert.equal(typeof hit.at.x, 'number')
  assert.ok(hit.expected !== undefined && hit.actual !== undefined)
})

test('missing deck fixture also reports boats and dock', () => {
  const result = diagnose(load('grok-infra-missing-deck.json'), 'day')
  assert.ok(result.findings.some(f => f.code === 'boats'))
  assert.ok(result.findings.some(f => f.code === 'additional_dock'))
})

test('CLI day/night exits', () => {
  const pass = spawnSync(process.execPath, ['tools/grok-infrastructure-spec.mjs'], { encoding: 'utf8', cwd: root })
  assert.equal(pass.status, 0, pass.stderr)
  assert.match(pass.stdout, /PASS synthetic infrastructure day/)
  assert.match(pass.stdout, /PASS synthetic infrastructure night/)
  const fail = spawnSync(process.execPath, ['tools/grok-infrastructure-spec.mjs', 'fixtures/grok-infra-dup-crossing.json'], { encoding: 'utf8', cwd: root })
  assert.equal(fail.status, 1)
  assert.match(fail.stderr, /stone_field_count/)
})
