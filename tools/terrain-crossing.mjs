// Terrain checks for the synthetic crossing (issue #2). Reads the shared
// crossing fixture plus a terrain file, and reports elevation, grade, water
// edges, bank seams and travel in both directions, on foot and by vehicle.
// Static geometry only: no vehicles are simulated and nothing here speaks
// for the live game or for real-world engineering safety.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { check as checkCrossing } from './check-crossing.mjs'

const SAMPLE = 0.25 // metres between travel samples
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d
const pct = g => round(g * 100, 2) + '%'

// Road surface elevation at x, interpolated within the section holding x.
export function elevation(sections, x) {
  for (const s of sections) {
    const [x0, , x1] = s.road
    if (x >= x0 && x <= x1) return s.elevation[0] + (s.elevation[1] - s.elevation[0]) * (x - x0) / (x1 - x0)
  }
  return null
}

const surfaceAt = (crossing, lane, x, z, r) => crossing.sections.find(s => {
  const b = s[lane]
  return x >= b[0] && x <= b[2] && z - r >= b[1] && z + r <= b[3]
})

// Finished ground beside the corridor (terrain owns landforms). Lots follow
// the road profile along x and rise at parcelGround.drainToStreet away
// from the outer paved edge, so they drain toward the street and meet the
// walk without a step. Null where the profile does not reach.
export function groundAt(crossing, terrain, x, z) {
  const s = crossing.sections, drain = terrain.parcelGround?.drainToStreet ?? 0
  const base = elevation(s, x)
  if (base === null) return null
  const outer = z >= 0 ? Math.max(s[0].road[3], s[0].walk[3]) : Math.min(s[0].road[1], s[0].walk[1])
  return base + Math.max(0, z >= 0 ? z - outer : outer - z) * drain
}

// Parcel ground for the environment team: corners, range and slopes.
export function parcelGround(crossing, terrain) {
  const L = terrain.limits, errors = [], parcels = []
  const [wx0, wz0, wx1, wz1] = crossing.water, freeboard = terrain.waterLevel + L.bankFreeboard
  for (const [i, box] of (crossing.parcels ?? []).entries()) {
    const [x0, z0, x1, z1] = box, name = `parcel ${i + 1}`
    if (x0 < wx1 && x1 > wx0 && z0 < wz1 && z1 > wz0) { errors.push(`${name} overlaps the water`); continue }
    let lo = Infinity, hi = -Infinity, along = 0, missing = false
    for (let x = x0; x <= x1 + 1e-9; x += SAMPLE) for (const z of [z0, z1]) {
      const y = groundAt(crossing, terrain, x, z)
      if (y === null) { missing = true; continue }
      lo = Math.min(lo, y); hi = Math.max(hi, y)
      if (x > x0) along = Math.max(along, Math.abs(y - groundAt(crossing, terrain, x - SAMPLE, z)) / SAMPLE)
    }
    if (missing) { errors.push(`${name} extends past the road profile; no ground defined there`); continue }
    const cross = terrain.parcelGround.drainToStreet, steepest = Math.hypot(along, cross)
    if (steepest > L.parcelGrade + 1e-9) errors.push(`${name} ground slopes ${pct(steepest)}, over ${pct(L.parcelGrade)}`)
    if (lo < freeboard - 1e-9) errors.push(`${name} ground ${round(lo)} m is within ${L.bankFreeboard} m of the water`)
    const corner = (x, z) => round(groundAt(crossing, terrain, x, z))
    parcels.push({ name, box, corners: { [`${x0},${z0}`]: corner(x0, z0), [`${x1},${z0}`]: corner(x1, z0), [`${x0},${z1}`]: corner(x0, z1), [`${x1},${z1}`]: corner(x1, z1) },
      min: round(lo), max: round(hi), along: pct(along), drainToStreet: pct(cross), steepest: pct(steepest) })
  }
  // The ground meets the outer walk edge exactly, all along the corridor.
  const s = crossing.sections, edge = Math.max(s[0].road[3], s[0].walk[3])
  for (let x = s[0].road[0]; x <= s[2].road[2] + 1e-9; x += SAMPLE) {
    const step = Math.abs(groundAt(crossing, terrain, x, edge) - elevation(s, x))
    if (step > 1e-9) { errors.push(`ground steps ${round(step)} m off the walk edge at x=${round(x)}`); break }
  }
  return { errors, parcels }
}

// Walk one route end to end in the given direction, every SAMPLE metres.
function travel(crossing, terrain, kind, direction) {
  const lane = kind === 'vehicle' ? 'road' : 'walk'
  const { z, radius } = crossing.routes[kind]
  const first = crossing.sections[0][lane][0], last = crossing.sections[2][lane][2]
  const [a, b] = direction === 'forward' ? [first, last] : [last, first]
  const n = Math.round(Math.abs(b - a) / SAMPLE), errors = [], limit = terrain.limits[kind === 'vehicle' ? 'vehicleGrade' : 'pedestrianGrade']
  let prev = null, steepest = { grade: 0, at: a }, climb = 0, descent = 0, surfaces = []
  for (let i = 0; i <= n; i++) {
    const x = a + (b - a) * i / n
    const s = surfaceAt(crossing, lane, x, z, radius)
    if (!s) { errors.push(`${kind} ${direction}: no supported ${lane} at x=${round(x)}`); prev = null; continue }
    if (s.id === 'span' && !(x >= crossing.deck[0] && x <= crossing.deck[2])) errors.push(`${kind} ${direction}: span lane off the deck at x=${round(x)}`)
    if (surfaces.at(-1) !== s.id) surfaces.push(s.id)
    const y = elevation(crossing.sections, x)
    if (prev) {
      const dy = y - prev.y, dx = Math.abs(x - prev.x), grade = dy / dx
      if (Math.abs(dy) > terrain.limits.step + Math.abs(grade) * dx + 1e-9) errors.push(`${kind} ${direction}: elevation step ${round(dy)} m at x=${round(x)}`)
      if (Math.abs(grade) > Math.abs(steepest.grade) + 1e-12) steepest = { grade, at: round(prev.x) }
      if (dy > 0) climb += dy; else descent -= dy
    }
    prev = { x, y }
  }
  if (Math.abs(steepest.grade) > limit + 1e-9) errors.push(`${kind} ${direction}: grade ${pct(steepest.grade)} at x=${steepest.at} exceeds ${pct(limit)}`)
  return { kind, direction, from: [round(a), z], to: [round(b), z], surfaces, steepest: { grade: pct(steepest.grade), at: steepest.at }, climb: round(climb), descent: round(descent), errors }
}

// Shortest approach that carries its rise within every applicable limit:
// vehicle grade, pedestrian grade, and the grade break against the span.
export function requiredApproach(crossing, terrain, id) {
  const s = crossing.sections.find(x => x.id === id), span = crossing.sections[1]
  const L = terrain.limits, rise = Math.abs(s.elevation[1] - s.elevation[0])
  const spanGrade = Math.abs((span.elevation[1] - span.elevation[0]) / (span.road[2] - span.road[0]))
  const allowed = Math.min(L.vehicleGrade, L.pedestrianGrade, L.gradeBreak + spanGrade)
  return { id, length: s.road[2] - s.road[0], rise: round(rise), requiredLength: round(rise / allowed, 2) }
}

// Lengthen an approach outward to `length` metres, keeping its inner end,
// the deck and the crest exactly where they are. Returns a new crossing.
export function lengthen(crossing, id, length) {
  const c = structuredClone(crossing), s = c.sections.find(x => x.id === id)
  for (const lane of ['road', 'walk']) {
    if (id === 'left') s[lane][0] = s[lane][2] - length
    else s[lane][2] = s[lane][0] + length
  }
  return c
}

export function analyse(crossing, terrain) {
  const errors = [], base = checkCrossing(crossing)
  if (base.length) return { errors: base.map(e => 'crossing contract: ' + e) }
  if (terrain?.version !== 1 || terrain.unit !== 'm') return { errors: ['terrain: expected version 1 in meters'] }
  const L = terrain.limits, { sections, deck, water } = crossing
  // Approved elevations (the crest and other landmarks) must not move.
  for (const p of terrain.preserve ?? []) {
    const y = elevation(sections, p.x)
    if (y === null || Math.abs(y - p.y) > 1e-9) errors.push(`${p.name} elevation changed at x=${p.x}: ${y === null ? 'missing' : round(y)} m, approved ${p.y} m`)
  }
  // Approaches too short for their rise: say how far to lengthen them.
  const approaches = ['left', 'right'].map(id => requiredApproach(crossing, terrain, id))
  for (const a of approaches) if (a.length < a.requiredLength - 1e-9)
    errors.push(`lengthen ${a.id} approach from ${round(a.length, 2)} m to at least ${a.requiredLength} m (+${round(a.requiredLength - a.length, 2)} m), keeping the crest`)
  // Section grades and the change of grade at each join.
  const grades = sections.map(s => ({ id: s.id, grade: (s.elevation[1] - s.elevation[0]) / (s.road[2] - s.road[0]) }))
  for (let i = 1; i < grades.length; i++) {
    const brk = Math.abs(grades[i].grade - grades[i - 1].grade), at = sections[i].road[0]
    if (brk > L.gradeBreak + 1e-9) errors.push(`grade break ${pct(brk)} at x=${at} exceeds ${pct(L.gradeBreak)}`)
    // Breakover: a vehicle of length V straddling the join rides above or
    // below the surface by V * break / 4 at its middle.
    const sag = terrain.vehicle.length * brk / 4
    if (sag > terrain.vehicle.groundClearance + 1e-9) errors.push(`breakover ${round(sag)} m at x=${at} exceeds ground clearance ${terrain.vehicle.groundClearance} m`)
  }
  // Steepest grade over one vehicle length, anywhere on the road.
  let car = 0
  for (let x = sections[0].road[0]; x + terrain.vehicle.length <= sections[2].road[2] + 1e-9; x += SAMPLE) {
    car = Math.max(car, Math.abs(elevation(sections, x + terrain.vehicle.length) - elevation(sections, x)) / terrain.vehicle.length)
  }
  if (car > L.vehicleGrade + 1e-9) errors.push(`grade over a ${terrain.vehicle.length} m vehicle ${pct(car)} exceeds ${pct(L.vehicleGrade)}`)
  // Water edges: deck soffit over the water, deck bearing on each bank.
  const soffit = Math.min(...[water[0], water[2]].map(x => elevation(sections, x))) - terrain.deckDepth
  const clearance = soffit - terrain.waterLevel
  if (clearance < L.freeboard - 1e-9) errors.push(`deck clearance ${round(clearance)} m over water is below ${L.freeboard} m`)
  const bearing = [water[0] - deck[0], deck[2] - water[2]]
  bearing.forEach((b, i) => { if (b < L.deckBearing - 1e-9) errors.push(`${i ? 'right' : 'left'} deck bearing ${round(b)} m is below ${L.deckBearing} m`) })
  // Bank seams: each bank top sits on the water edge, clear of the water
  // and below the deck soffit, so ground, abutment and deck meet cleanly.
  const banks = []
  for (const side of ['left', 'right']) {
    const bank = terrain.banks?.find(b => b.side === side), edge = side === 'left' ? water[0] : water[2]
    if (!bank) { errors.push(`${side} bank missing`); continue }
    if (bank.x !== edge) errors.push(`${side} bank seam at x=${bank.x}, water edge at x=${edge}`)
    if (bank.top < terrain.waterLevel + L.bankFreeboard - 1e-9) errors.push(`${side} bank top ${bank.top} m is within ${L.bankFreeboard} m of the water`)
    if (bank.top > soffit + 1e-9) errors.push(`${side} bank top ${bank.top} m rises above the deck soffit ${round(soffit)} m`)
    banks.push({ side, x: bank.x, top: bank.top, aboveWater: round(bank.top - terrain.waterLevel), belowSoffit: round(soffit - bank.top) })
  }
  // Both routes, both directions.
  const trips = []
  for (const kind of ['pedestrian', 'vehicle']) for (const direction of ['forward', 'reverse']) {
    const t = travel(crossing, terrain, kind, direction)
    errors.push(...t.errors); trips.push(t)
  }
  // Parcel ground is optional in the terrain file, so older files still check.
  const lots = terrain.parcelGround ? parcelGround(crossing, terrain) : null
  if (lots) errors.push(...lots.errors)
  const handoff = {
    ...(lots && { parcelGround: { drainToStreet: pct(terrain.parcelGround.drainToStreet), parcels: lots.parcels } }),
    tieIns: {
      approachStart: sections[0].road[0], leftDeckEnd: deck[0], leftWaterEdge: water[0],
      rightWaterEdge: water[2], rightDeckEnd: deck[2], approachEnd: sections[2].road[2]
    },
    roadEdges: { z: [sections[0].road[1], sections[0].road[3]] },
    walkEdges: { z: [sections[0].walk[1], sections[0].walk[3]] },
    routeEndpoints: Object.fromEntries(['pedestrian', 'vehicle'].map(k => {
      const lane = k === 'vehicle' ? 'road' : 'walk', z = crossing.routes[k].z
      return [k, { start: [sections[0][lane][0], z, elevation(sections, sections[0][lane][0])], end: [sections[2][lane][2], z, elevation(sections, sections[2][lane][2])], radius: crossing.routes[k].radius }]
    })),
    scaleAnchors: {
      vehicleLength: terrain.vehicle.length,
      vehicleWidthEnvelope: 2 * crossing.routes.vehicle.radius,
      roadWidth: sections[0].road[3] - sections[0].road[1],
      vehiclesAbreast: Math.floor((sections[0].road[3] - sections[0].road[1]) / (2 * crossing.routes.vehicle.radius)),
      sidewalkWidth: sections[0].walk[3] - sections[0].walk[1],
      approachLengthInVehicles: round((sections[0].road[2] - sections[0].road[0]) / terrain.vehicle.length, 1)
    }
  }
  return {
    errors,
    grades: grades.map(g => ({ id: g.id, grade: pct(g.grade) })),
    gradeOverVehicle: pct(car),
    approaches: approaches.map(a => ({ ...a, spare: round(a.length - a.requiredLength, 2) })),
    deck: { soffit: round(soffit), clearance: round(clearance), bearing: bearing.map(b => round(b)) },
    banks, trips, handoff
  }
}

// Elevation profile and plan as a standalone SVG (generated, never committed).
// Pass the same `range` ([x0, x1]) to compare two crossings at one scale.
export function svg(crossing, terrain, report, range) {
  const W = 900, H = 420
  const [x0, x1] = range ?? [crossing.sections[0].road[0], crossing.sections[2].road[2]]
  const X = x => 60 + (x - x0) / (x1 - x0) * (W - 120)
  // Profile on top (60 px per vertical metre), plan below (3 px per metre).
  const top = Math.max(1, ...crossing.sections.flatMap(s => s.elevation)), vs = 72 / top
  const Y = y => 125 - y * vs, Z = z => 345 + z * 3
  const exaggerate = round(vs / ((W - 120) / (x1 - x0)), 1)
  const prof = crossing.sections.map(s => `${X(s.road[0])},${Y(s.elevation[0])} ${X(s.road[2])},${Y(s.elevation[1])}`).join(' ')
  const r = (b, fill) => `<rect x="${X(b[0])}" y="${Z(b[1])}" width="${X(b[2]) - X(b[0])}" height="${Z(b[3]) - Z(b[1])}" fill="${fill}"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="sans-serif" font-size="12">
<rect width="${W}" height="${H}" fill="#fff"/>
<text x="20" y="24" font-size="15" font-weight="bold">Synthetic crossing — elevation profile (vertical ${exaggerate}x) and plan</text>
<rect x="${X(crossing.water[0])}" y="${Y(terrain.waterLevel)}" width="${X(crossing.water[2]) - X(crossing.water[0])}" height="${Math.min(55, Y(terrain.waterLevel - 1.1) - Y(terrain.waterLevel))}" fill="#7fb6d6"/>
<line x1="${X(crossing.deck[0])}" y1="${Y(report.deck.soffit)}" x2="${X(crossing.deck[2])}" y2="${Y(report.deck.soffit)}" stroke="#888" stroke-dasharray="4 3"/>
<polyline points="${prof}" fill="none" stroke="#333" stroke-width="3"/>
${report.banks.map(b => `<circle cx="${X(b.x)}" cy="${Y(b.top)}" r="4" fill="#8a6d3b"/>`).join('')}
<text x="${X(crossing.deck[2]) + 8}" y="${Y(report.deck.soffit) + 4}">deck soffit, ${report.deck.clearance} m over water</text>
${report.grades.map((g, i) => { const s = crossing.sections[i]; return `<text x="${X((s.road[0] + s.road[2]) / 2)}" y="${Y(Math.max(...s.elevation)) - 10}" text-anchor="middle">${g.id} ${g.grade}</text>` }).join('')}
${r(crossing.water, '#7fb6d6')}${crossing.sections.map(s => r(s.road, '#555') + r(s.walk, '#cfc6b4')).join('')}
${['pedestrian', 'vehicle'].map(k => `<line x1="${X(crossing.sections[0].road[0])}" y1="${Z(crossing.routes[k].z)}" x2="${X(crossing.sections[2].road[2])}" y2="${Z(crossing.routes[k].z)}" stroke="${k === 'vehicle' ? '#f5dfaa' : '#2e8b57'}" stroke-width="2"/>`).join('')}
<text x="20" y="${H - 12}">${report.errors.length ? 'FAIL: ' + report.errors.length + ' finding(s)' : 'PASS'} · grade over ${terrain.vehicle.length} m vehicle ${report.gradeOverVehicle} · synthetic fixture only</text>
</svg>`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), json = args.includes('--json'), at = args.indexOf('--svg')
    const out = at >= 0 ? args[at + 1] : null
    const files = args.filter((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1))
    const here = dirname(fileURLToPath(import.meta.url))
    const terrainPath = files[1] ?? resolve(here, '../fixtures/terrain.json')
    const terrain = JSON.parse(readFileSync(terrainPath, 'utf8'))
    const crossingPath = files[0] ?? resolve(dirname(terrainPath), terrain.crossing)
    const crossing = JSON.parse(readFileSync(crossingPath, 'utf8'))
    const report = analyse(crossing, terrain)
    if (out && !report.errors[0]?.startsWith("crossing contract") && report.deck) writeFileSync(out, svg(crossing, terrain, report))
    if (json) console.log(JSON.stringify(report, null, 2))
    else if (report.errors.length) console.error(report.errors.join('\n'))
    else if (report.handoff.parcelGround) console.log(`PASS synthetic terrain: grades ${report.grades.map(g => g.id + ' ' + g.grade).join(', ')}; ${report.gradeOverVehicle} over a ${terrain.vehicle.length} m vehicle; deck clearance ${report.deck.clearance} m; ${report.trips.length} trips both ways; parcel ground ${report.handoff.parcelGround.parcels.map(p => p.min + '–' + p.max + ' m').join(', ')}`)
    else console.log(`PASS synthetic terrain: grades ${report.grades.map(g => g.id + ' ' + g.grade).join(', ')}; ${report.gradeOverVehicle} over a ${terrain.vehicle.length} m vehicle; deck clearance ${report.deck.clearance} m; ${report.trips.length} trips both ways`)
    if (report.errors.length) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
