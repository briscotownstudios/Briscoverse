// Abacus.ai campus blockout placement checker (issue #3, additive).
// Reads fixtures/abacus-campus.json: an INVENTED set of campus areas on two
// synthetic parcels. Verifies the blockout contract only — footprints on parcel
// land, clear of reserved water/road rectangles and of each other, a "proposed"
// ground sign per area, sane massing against a 5 m reference vehicle, and a
// crowding cap. Static geometry only: no rendering, no gameplay, no real map,
// source, coordinates or assets. Passing here says nothing about the live game.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const num = Number.isFinite
const box = a => Array.isArray(a) && a.length === 4 && a.every(num) && a[0] < a[2] && a[1] < a[3]
const pt = a => Array.isArray(a) && a.length === 2 && a.every(num)
const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const area = r => (r[2] - r[0]) * (r[3] - r[1])
const square = ([x, z], s) => [x - s / 2, z - s / 2, x + s / 2, z + s / 2]
const round = v => Math.round(v * 100) / 100

/** Every solid footprint in the blockout, tagged by owning area. */
export function footprints(campus) {
  const out = []
  for (const a of campus.areas) {
    for (const b of a.buildings) out.push({id: b.id, area: a.id, rect: b.footprint, height: b.height, kind: b.kind ?? 'shell'})
  }
  return out
}

function validate(campus) {
  if (campus?.version !== 1 || campus.unit !== 'm') return 'expected campus version 1 in meters'
  const {reference: ref, rules, quality, reserved, areas} = campus
  if (![ref?.vehicle?.length, ref?.vehicle?.width].every(num)) return 'invalid reference vehicle'
  if (!rules || !num(rules.maxCoverage) || !num(rules.minSignHeight) || !num(rules.minBuildingSide)) return 'invalid rules'
  if (!quality?.low || !quality?.ultra) return 'invalid quality tiers'
  if (!Array.isArray(reserved) || !reserved.every(r => typeof r.id === 'string' && box(r.rect)
      && ['water', 'road', 'gate'].includes(r.kind))) return 'invalid reserved areas'
  if (!Array.isArray(areas) || !areas.length) return 'no campus areas'
  for (const a of areas) {
    if (typeof a.id !== 'string' || !box(a.parcel)) return 'invalid area ' + (a.id ?? '?')
    if (!Array.isArray(a.buildings) || !a.buildings.every(b => typeof b.id === 'string' && box(b.footprint) && num(b.height)))
      return a.id + ' has invalid buildings'
    const s = a.sign
    if (!s || !pt(s.at) || !num(s.height) || typeof s.text !== 'string') return a.id + ' missing ground sign'
    if (s.status !== 'proposed') return a.id + ' sign status must be "proposed"'
    if (!/proposed/i.test(s.text)) return a.id + ' sign text must read as proposed'
  }
  const ids = [...areas, ...footprints(campus)].map(o => o.id)
  if (new Set(ids).size !== ids.length) return 'duplicate ids'
  return null
}

export function check(campus) {
  const invalid = validate(campus)
  if (invalid) return {errors: [invalid]}
  const errors = [], {rules, reserved} = campus
  const all = footprints(campus)
  const ref = campus.reference.vehicle

  for (const a of campus.areas) {
    const mine = all.filter(f => f.area === a.id)
    // Every building sits on its own parcel land.
    for (const f of mine) if (!inside(f.rect, a.parcel)) errors.push(f.id + ' outside parcel ' + a.id)
    // Crowding cap: built coverage must stay under the limit so the area reads as a campus, not a wall.
    const cover = mine.reduce((s, f) => s + area(f.rect), 0) / area(a.parcel)
    if (cover > rules.maxCoverage) errors.push(a.id + ' overcrowded: coverage ' + round(cover) + ' over ' + rules.maxCoverage)
    // The proposed ground sign must stand on its own parcel and read at human scale.
    if (!inside(square(a.sign.at, 0.5), a.parcel)) errors.push(a.id + ' sign off parcel')
    if (a.sign.height < rules.minSignHeight) errors.push(a.id + ' sign below ' + rules.minSignHeight + ' m')
  }

  // Footprints clear of reserved water, roads and the gate approach, and of each other.
  for (const [i, f] of all.entries()) {
    for (const r of reserved) if (overlap(f.rect, r.rect)) errors.push(f.id + ' crosses reserved ' + r.id + ' (' + r.kind + ')')
    for (const o of all.slice(0, i)) if (overlap(f.rect, o.rect)) errors.push(f.id + ' overlaps ' + o.id)
  }

  // Massing sanity against the 5 m reference vehicle: no sliver shells, no stunted heights.
  for (const f of all) {
    const w = Math.min(f.rect[2] - f.rect[0], f.rect[3] - f.rect[1])
    if (w < rules.minBuildingSide) errors.push(f.id + ' narrower than ' + rules.minBuildingSide + ' m')
    if (f.rect[2] - f.rect[0] < ref.length || f.rect[3] - f.rect[1] < ref.length)
      errors.push(f.id + ' shorter than one reference vehicle (' + ref.length + ' m) on a side')
    if (f.height < 2.4) errors.push(f.id + ' height below a single storey')
  }

  // Campus must sit behind the gate line (toward -Z), never in front of it.
  const gate = reserved.find(r => r.kind === 'gate')
  if (gate) for (const f of all) if (f.rect[3] > gate.rect[1]) errors.push(f.id + ' in front of the gate line')

  const coverage = campus.areas.map(a => ({
    area: a.id, buildings: all.filter(f => f.area === a.id).length,
    coverage: round(all.filter(f => f.area === a.id).reduce((s, f) => s + area(f.rect), 0) / area(a.parcel))
  }))
  return {errors, areas: campus.areas.length, buildings: all.length, coverage}
}

export function load(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const path = process.argv[2] ?? new URL('../fixtures/abacus-campus.json', import.meta.url)
    const r = check(load(path))
    if (r.errors.length) {
      console.error(r.errors.join('\n'))
      process.exitCode = 1
    } else {
      console.log('PASS synthetic campus blockout (fixture only, not game verification)')
      console.log(`areas: ${r.areas}, building shells: ${r.buildings}`)
      for (const c of r.coverage) console.log(`area ${c.area}: ${c.buildings} shells, coverage ${c.coverage}`)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
