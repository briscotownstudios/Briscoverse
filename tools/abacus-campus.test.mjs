import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { check, footprints } from './abacus-campus.mjs'

const base = () => JSON.parse(readFileSync(new URL('../fixtures/abacus-campus.json', import.meta.url), 'utf8'))

test('bundled fixture passes; input untouched', () => {
  const c = base(), copy = structuredClone(c)
  const r = check(c)
  assert.deepEqual(r.errors, [])
  assert.equal(r.areas, 3)
  assert.equal(r.buildings, footprints(c).length)
  assert.deepEqual(c, copy)
})

test('wrong version or unit rejected', () => {
  assert.ok(check({ ...base(), version: 2 }).errors.length)
  assert.ok(check({ ...base(), unit: 'ft' }).errors.length)
})

test('building off its parcel rejected', () => {
  const c = base()
  c.areas[0].buildings[0].footprint = [100, -38, 110, -28]
  assert.ok(check(c).errors.some(e => /outside parcel/.test(e)))
})

test('building crossing reserved water rejected', () => {
  const c = base()
  c.areas[1].buildings[0].footprint = [31, -38, 39, -26] // into the channel (x 30..40)
  assert.ok(check(c).errors.some(e => /reserved channel/.test(e)))
})

test('building in front of the gate line rejected', () => {
  const c = base()
  c.areas[0].buildings[0].footprint = [3, -3, 13, -1] // z past the gate (-4)
  assert.ok(check(c).errors.some(e => /in front of the gate/.test(e)))
})

test('overlapping shells rejected', () => {
  const c = base()
  c.areas[0].buildings[1].footprint = [...c.areas[0].buildings[0].footprint]
  assert.ok(check(c).errors.some(e => /overlaps/.test(e)))
})

test('overcrowded parcel rejected', () => {
  const c = base()
  c.areas[0].buildings.push({ id: 'civic-bulk', kind: 'shell', footprint: [3, -27, 28, -12], height: 6 })
  assert.ok(check(c).errors.some(e => /overcrowded/.test(e)))
})

test('non-proposed sign rejected', () => {
  const c = base()
  c.areas[0].sign.status = 'operating'
  assert.ok(check(c).errors.some(e => /proposed/.test(e)))
})

test('sign text without "proposed" rejected', () => {
  const c = base()
  c.areas[0].sign.text = 'Civic hall'
  assert.ok(check(c).errors.some(e => /proposed/i.test(e)))
})

test('sliver shell shorter than a reference vehicle rejected', () => {
  const c = base()
  c.areas[0].buildings[0].footprint = [3, -38, 6, -35] // 3 m < 5 m vehicle on a side
  assert.ok(check(c).errors.some(e => /reference vehicle|narrower/.test(e)))
})

test('duplicate ids rejected', () => {
  const c = base()
  c.areas[1].buildings[0].id = 'civic-main'
  assert.ok(check(c).errors.some(e => /duplicate ids/.test(e)))
})
