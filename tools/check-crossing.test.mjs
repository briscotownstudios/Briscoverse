import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { check } from './check-crossing.mjs'

const fixture = JSON.parse(readFileSync(new URL('../fixtures/crossing.json',import.meta.url),'utf8'))
test('continuous example', () => assert.deepEqual(check(fixture),[]))
for (const [reason,breakIt] of [
  ['meters', f => f.unit = 'ft'],
  ['site rectangles', f => f.water[0] = null],
  ['invalid crossing sections', f => f.sections.pop()],
  ['route envelopes', f => f.routes.vehicle.radius = -1],
  ['walk seam', f => f.sections[2].walk[0] += 0.2],
  ['road seam', f => f.sections[0].road[2] -= 0.1],
  ['deck must span', f => f.deck[0] = -5],
  ['unsupported crossing', f => f.deck[3] = 5],
  ['elevation discontinuity', f => f.sections[1].elevation[0] += 0.1],
  ['lateral clearance', f => f.routes.pedestrian.z = 5.8],
  ['reserved area', f => f.parcels[0][1] = 3],
  ['outside parcels', f => f.props.push([16,4,17,5])],
  ['overlapping prop', f => f.props.push(f.props[0])]
]) test(reason, () => {
  const broken = structuredClone(fixture)
  breakIt(broken)
  assert.ok(check(broken).some(e => e.includes(reason)))
})
