import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { diagnose, formatReport } from './grok-check-route.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const clear = load('grok-route.json')
const crossing = load('crossing.json')
const clearBytes = readFileSync(new URL('../fixtures/grok-route.json', import.meta.url))

function assertFindingShape(finding) {
  assert.equal(typeof finding.code, 'string')
  assert.equal(typeof finding.at.x, 'number')
  assert.ok(finding.at.y === null || typeof finding.at.y === 'number')
  assert.equal(typeof finding.at.z, 'number')
  assert.ok(finding.expected !== undefined)
  assert.ok(finding.actual !== undefined)
}

function assertReportMeta(report) {
  assert.equal(typeof report.samples, 'number')
  assert.ok(report.samples > 0)
  assert.equal(typeof report.runtimeMs, 'number')
  assert.ok(report.runtimeMs >= 0)
  assert.equal(typeof report.environment.node, 'string')
  assert.equal(typeof report.environment.platform, 'string')
  assert.match(report.scope, /synthetic fixture/)
  assert.match(report.scope, /not real playable game verification/)
}

test('known clear synthetic crossing', () => {
  const report = diagnose(clear)
  assert.equal(report.ok, true)
  assert.deepEqual(report.findings, [])
  assert.equal(report.samples, 289)
  assert.equal(report.measurements.leftApproachClearance, 0.6)
  assert.equal(report.measurements.rightApproachClearance, 0.6)
  assertReportMeta(report)
  const text = formatReport(report)
  assert.match(text, /PASS synthetic pedestrian route diagnostic/)
  assert.match(text, /samples: 289/)
  assert.match(text, /runtime_ms:/)
  assert.match(text, /environment: Node /)
  assert.match(text, /not real playable game verification/)
})

test('shared synthetic crossing is a reusable input', () => {
  const report = diagnose(crossing)
  assert.equal(report.ok, true)
  assert.equal(report.samples, 289)
  assertReportMeta(report)
})

test('clear fixture bytes stay unchanged', () => {
  diagnose(clear)
  const after = readFileSync(new URL('../fixtures/grok-route.json', import.meta.url))
  assert.deepEqual(after, clearBytes)
})

for (const [file, code] of [
  ['grok-route-gap.json', 'route_gap'],
  ['grok-route-blocked.json', 'blocked_approach'],
  ['grok-route-sidewalk.json', 'sidewalk_discontinuity'],
  ['grok-route-water.json', 'unsafe_water_entry'],
  ['grok-route-clearance.json', 'collision_clearance'],
  ['grok-route-grade.json', 'founder_grade']
]) test('detects ' + code + ' in ' + file, () => {
  const report = diagnose(load(file))
  assert.equal(report.ok, false)
  assert.ok(report.findings.some(f => f.code === code))
  for (const finding of report.findings) assertFindingShape(finding)
  assertReportMeta(report)
})

test('blocked fixture flags both approaches', () => {
  const report = diagnose(load('grok-route-blocked.json'))
  assert.ok(report.findings.some(f => f.detail === 'left approach blocked'))
  assert.ok(report.findings.some(f => f.detail === 'right approach blocked'))
})

test('clearance fixture measures both approaches', () => {
  const report = diagnose(load('grok-route-clearance.json'))
  assert.ok(report.measurements.leftApproachClearance < 0)
  assert.ok(report.measurements.rightApproachClearance < 0)
  assert.ok(report.findings.some(f => f.detail === 'left approach sidewalk clearance'))
  assert.ok(report.findings.some(f => f.detail === 'right approach sidewalk clearance'))
})

test('grade fixture reports Founder ascent expected and actual', () => {
  const report = diagnose(load('grok-route-grade.json'))
  const ascent = report.findings.find(f => f.detail === 'left approach grade')
  assert.ok(ascent)
  assert.equal(ascent.expected.maxGrade, clear.founder.maxGrade)
  assert.ok(Math.abs(ascent.actual.grade) > clear.founder.maxGrade)
})

test('in-memory gap does not rewrite the original fixture', () => {
  const broken = structuredClone(clear)
  broken.sections[0].walk[2] -= 0.4
  broken.sections[0].road[2] -= 0.4
  const report = diagnose(broken)
  assert.ok(report.findings.some(f => f.code === 'route_gap'))
  assert.equal(clear.sections[0].walk[2], -8)
})

test('CLI passes the clear fixture and records the report meta', () => {
  const result = spawnSync(process.execPath, ['tools/grok-check-route.mjs', 'fixtures/grok-route.json'], {
    encoding: 'utf8',
    cwd: root
  })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /PASS synthetic pedestrian route diagnostic/)
  assert.match(result.stdout, /samples: 289/)
  assert.match(result.stdout, /runtime_ms:/)
  assert.match(result.stdout, /environment: Node /)
  assert.match(result.stdout, /not real playable game verification/)
})

test('CLI rejects a broken fixture with exit 1', () => {
  const result = spawnSync(process.execPath, ['tools/grok-check-route.mjs', 'fixtures/grok-route-gap.json'], {
    encoding: 'utf8',
    cwd: root
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /route_gap/)
  assert.match(result.stderr, /expected /)
  assert.match(result.stderr, /actual /)
})

test('CLI returns exit 2 for unreadable input', () => {
  const result = spawnSync(process.execPath, ['tools/grok-check-route.mjs', 'fixtures/missing-grok-route.json'], {
    encoding: 'utf8',
    cwd: root
  })
  assert.equal(result.status, 2)
})
