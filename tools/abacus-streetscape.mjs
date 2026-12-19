// Abacus.ai streetscape checker for the synthetic crossing (issue #3).
// Reads fixtures/crossing.json (shared, read-only) and fixtures/abacus-streetscape.json.
// Static geometry and a simplified lighting model only: no rendering, no gameplay.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { check as checkSite } from './check-crossing.mjs'
import { realism, groundAt, groundSource } from './abacus-realism.mjs'
import { existsSync } from 'node:fs'

const num = Number.isFinite
const box = a => Array.isArray(a) && a.length === 4 && a.every(num) && a[0] < a[2] && a[1] < a[3]
const pt = a => Array.isArray(a) && a.length === 2 && a.every(num)
const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const square = ([x, z], s) => [x - s / 2, z - s / 2, x + s / 2, z + s / 2]
const round = v => Math.round(v * 100) / 100
const rectDist = ([x, z], r) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - z, 0, z - r[3]))
const circleHitsRect = (c, rad, r) => rectDist(c, r) < rad

/** Linear road-profile elevation at x (provisional base height until terrain supplies parcel heights). */
export function roadElevation(sections, x) {
  const s = sections.find(s => x >= s.road[0] && x <= s.road[2])
    ?? (x < sections[0].road[0] ? sections[0] : sections.at(-1))
  const t = Math.min(1, Math.max(0, (x - s.road[0]) / (s.road[2] - s.road[0])))
  return s.elevation[0] + t * (s.elevation[1] - s.elevation[0])
}

/** Ground footprints of every solid object, new and existing. */
export function solids(site, street) {
  const out = site.props.map((rect, i) => ({id: 'prop ' + i, kind: 'existing', rect, height: Infinity, width: Infinity, existing: true}))
  for (const h of street.houses) out.push({id: h.id, kind: 'house', rect: h.footprint, height: h.ridge,
    width: Math.min(h.footprint[2] - h.footprint[0], h.footprint[3] - h.footprint[1])})
  for (const it of street.items) {
    if (it.kind === 'tree') out.push({id: it.id, kind: it.kind, rect: square(it.at, it.trunk), height: it.canopyBase, width: it.trunk})
    else if (it.kind === 'lamp') out.push({id: it.id, kind: it.kind, rect: square(it.at, it.pole), height: it.height, width: it.pole})
    else if (it.kind === 'sign') out.push({id: it.id, kind: it.kind, rect: square(it.at, it.post), height: it.height, width: it.post})
    else if (it.kind === 'curb' || it.kind === 'shrub') out.push({id: it.id, kind: it.kind, rect: it.rect, height: it.height,
      width: Math.min(it.rect[2] - it.rect[0], it.rect[3] - it.rect[1])})
  }
  return out
}

/** Elevated parts that can overhang: tree canopies (circles) and sign panels (rects). */
function overheads(street) {
  const out = []
  for (const it of street.items) {
    if (it.kind === 'tree') out.push({id: it.id, circle: it.at, radius: it.canopyRadius, base: it.canopyBase})
    if (it.kind === 'sign') out.push({id: it.id, rect: [it.at[0] - it.panelWidth / 2, it.at[1] - 0.025,
      it.at[0] + it.panelWidth / 2, it.at[1] + 0.025], base: it.panelBottom})
  }
  return out
}
const overheadHits = (o, r) => o.circle ? circleHitsRect(o.circle, o.radius, r) : overlap(o.rect, r)

function validate(street) {
  if (street?.version !== 1 || street.unit !== 'm') return 'expected streetscape version 1 in meters'
  const {references: ref, rules, quality, houses, clear, items} = street
  if (![ref?.car?.length, ref?.car?.width, ref?.door?.width, ref?.door?.height, ref?.person?.height].every(num))
    return 'invalid reference objects'
  if (!rules || !quality?.fast || !quality?.ultra) return 'invalid rules or quality modes'
  if (!street.grading || !street.pbr || !street.surfaces?.materials) return 'invalid grading, pbr or materials'
  if (!Array.isArray(houses) || !houses.every(h => typeof h.id === 'string' && box(h.footprint) && num(h.ridge)
      && num(h.storeys) && num(h.storeyHeight) && num(h.floorY) && num(h.door?.x) && num(h.door?.width) && num(h.door?.height)))
    return 'invalid houses'
  if (!Array.isArray(clear) || !clear.every(c => ['driveway', 'path'].includes(c.kind) && box(c.rect)))
    return 'invalid clear zones'
  const shapes = {tree: it => pt(it.at) && [it.trunk, it.height, it.canopyRadius, it.canopyBase].every(num),
    lamp: it => pt(it.at) && [it.pole, it.height, it.lumens].every(num),
    sign: it => pt(it.at) && [it.post, it.panelWidth, it.panelBottom, it.height].every(num),
    curb: it => box(it.rect) && num(it.height),
    shrub: it => box(it.rect) && num(it.height)}
  if (!Array.isArray(items) || !items.every(it => typeof it.id === 'string' && shapes[it.kind]?.(it)))
    return 'invalid streetscape items'
  const ids = [...houses, ...clear, ...items].map(o => o.id)
  if (new Set(ids).size !== ids.length) return 'duplicate ids'
  return null
}

/** Segment/rectangle intersection (Liang-Barsky). */
function segmentHitsRect([x0, z0], [x1, z1], r) {
  let t0 = 0, t1 = 1
  const dx = x1 - x0, dz = z1 - z0
  for (const [p, q] of [[-dx, x0 - r[0]], [dx, r[2] - x0], [-dz, z0 - r[1]], [dz, r[3] - z0]]) {
    if (p === 0) { if (q < 0) return false; continue }
    const t = q / p
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t }
    else { if (t < t0) return false; if (t < t1) t1 = t }
  }
  return t0 < t1
}
function segmentRectGap(a, b, r) {
  let best = Infinity
  for (let i = 0; i <= 200; i++) {
    const t = i / 200
    best = Math.min(best, rectDist([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], r))
  }
  return best
}

/** Two-way sightlines from each driveway exit to the pedestrian and vehicle routes. */
export function sightlines(site, street) {
  const {rules} = street
  const xs = site.sections.flatMap(s => [s.road[0], s.road[2]])
  const [siteMin, siteMax] = [Math.min(...xs), Math.max(...xs)]
  const blockers = solids(site, street).filter(s => s.height > rules.sightBlockHeight && s.width > rules.sightPermeableWidth)
  const out = []
  for (const d of street.clear.filter(c => c.kind === 'driveway')) {
    const eye = [(d.rect[0] + d.rect[2]) / 2, d.rect[1] + rules.driverSetback]
    for (const route of ['pedestrian', 'vehicle']) for (const dir of [-1, 1]) {
      const required = rules.sightDistance[route], z = site.routes[route].z
      const reach = dir < 0 ? eye[0] - siteMin : siteMax - eye[0]
      const blocked = dist => blockers.find(b => segmentHitsRect(eye, [eye[0] + dir * dist, z], b.rect))
      let clear = 0, blocker = null
      for (let dist = 0.5; dist <= Math.min(required, reach) + 1e-9; dist += 0.5) {
        const hit = blocked(dist)
        if (hit) { blocker = hit.id; break }
        clear = dist
      }
      const target = [eye[0] + dir * clear, z]
      const margin = clear ? Math.min(...blockers.map(b => segmentRectGap(eye, target, b.rect))) : 0
      out.push({driveway: d.id, route, direction: dir < 0 ? '-X' : '+X', required, clear,
        blocker, limitedBySite: !blocker && reach < required, margin: round(margin)})
    }
  }
  return out
}

/** Free walking widths of the shared sidewalk sections and Abacus pedestrian paths. */
export function walkingClearance(site, street) {
  const all = solids(site, street), over = overheads(street)
  const corridors = [
    ...site.sections.map(s => ({id: s.id + ' sidewalk', rect: s.walk, width: s.walk[3] - s.walk[1]})),
    ...street.clear.filter(c => c.kind === 'path').map(c => ({id: c.id, rect: c.rect,
      width: Math.min(c.rect[2] - c.rect[0], c.rect[3] - c.rect[1])}))]
  return corridors.map(c => {
    const intrusions = [...all.filter(s => overlap(s.rect, c.rect)).map(s => s.id),
      ...over.filter(o => o.base < street.rules.walkHeadroom && overheadHits(o, c.rect)).map(o => o.id)]
    const nearest = Math.min(...all.filter(s => !overlap(s.rect, c.rect)).map(s => {
      const gx = Math.max(s.rect[0] - c.rect[2], c.rect[0] - s.rect[2], 0)
      const gz = Math.max(s.rect[1] - c.rect[3], c.rect[1] - s.rect[3], 0)
      return Math.hypot(gx, gz)
    }))
    return {id: c.id, width: round(c.width), free: intrusions.length ? 0 : round(c.width), intrusions, nearestSolid: round(nearest)}
  })
}

export const lampOn = (street, sunElevation) => sunElevation < street.rules.lampOnBelowSunElevation

/** Horizontal illuminance (lux) at ground point p: isotropic downward hemisphere, inverse-square cosine law. */
export function illuminance(p, lamps) {
  return lamps.reduce((sum, l) => {
    const d2 = (p[0] - l.at[0]) ** 2 + (p[1] - l.at[1]) ** 2 + l.height ** 2
    return sum + (l.lumens / (2 * Math.PI)) * (l.height / Math.sqrt(d2)) / d2
  }, 0)
}

/** Same view (one per parcel, along the pedestrian route) measured in Fast and Ultra, day and night. */
export function lighting(site, street) {
  const {rules, quality} = street
  const lamps = street.items.filter(i => i.kind === 'lamp')
  const z = site.routes.pedestrian.z
  return site.parcels.map((parcel, i) => {
    const camera = [(parcel[0] + parcel[2]) / 2, z]
    const samples = []
    for (let x = parcel[0]; x <= parcel[2] + 1e-9; x += rules.sampleStep) samples.push([x, z])
    const modes = {}
    for (const [mode, q] of Object.entries(quality)) {
      const active = [...lamps].sort((a, b) => Math.hypot(a.at[0] - camera[0], a.at[1] - camera[1])
        - Math.hypot(b.at[0] - camera[0], b.at[1] - camera[1])).slice(0, q.maxDynamicLights)
      modes[mode] = {}
      for (const [phase, sun] of [['day', 45], ['night', -20]]) {
        const lit = lampOn(street, sun) ? active : []
        const lux = samples.map(p => illuminance(p, lit))
        modes[mode][phase] = {lampsOn: lit.length, min: round(Math.min(...lux)),
          avg: round(lux.reduce((a, b) => a + b, 0) / lux.length), max: round(Math.max(...lux))}
      }
    }
    return {view: 'parcel ' + i, camera, samples: samples.length, ...modes}
  })
}

/** Scale checks against the reference car, door and person, and against the existing house. */
function scale(site, street, errors) {
  const {references: ref, rules} = street
  for (const h of street.houses) {
    const d = h.door
    if (Math.abs(d.width - ref.door.width) > 0.15 * ref.door.width) errors.push(h.id + ' door width out of scale')
    if (Math.abs(d.height - ref.door.height) > 0.1 * ref.door.height || d.height < ref.person.height + 0.2)
      errors.push(h.id + ' door height out of scale')
    if (h.storeyHeight < 2.7 || h.storeyHeight > 3.6) errors.push(h.id + ' storey height out of scale')
    if (h.ridge < h.storeys * h.storeyHeight) errors.push(h.id + ' ridge below top storey')
    if (d.x - d.width / 2 < h.footprint[0] || d.x + d.width / 2 > h.footprint[2]) errors.push(h.id + ' door outside facade')
    const near = site.props[h.matches]
    if (near) {
      const area = r => (r[2] - r[0]) * (r[3] - r[1])
      const ownParcel = r => site.parcels.find(p => inside(r, p))
      if (Math.abs(area(h.footprint) / area(near) - 1) > 0.25) errors.push(h.id + ' footprint does not match prop ' + h.matches)
      const setback = r => r[1] - (ownParcel(r)?.[1] ?? r[1])
      if (Math.abs(setback(h.footprint) - setback(near)) > 1) errors.push(h.id + ' setback does not match prop ' + h.matches)
    }
    const path = street.clear.find(c => c.kind === 'path' && c.rect[0] <= d.x - d.width / 2
      && c.rect[2] >= d.x + d.width / 2 && c.rect[3] >= h.footprint[1])
    if (!path) errors.push(h.id + ' door has no clear path to the frontage')
  }
  for (const c of street.clear.filter(c => c.kind === 'driveway')) {
    const [w, l] = [c.rect[2] - c.rect[0], c.rect[3] - c.rect[1]]
    if (w < ref.car.width + 1.2) errors.push(c.id + ' driveway too narrow for reference car')
    if (l < ref.car.length + 1) errors.push(c.id + ' driveway too short for reference car')
  }
  for (const it of street.items) {
    if (it.kind === 'lamp' && (it.height < 4 || it.height > 8)) errors.push(it.id + ' lamp height out of scale')
    if (it.kind === 'tree' && (it.height < 3 || it.height > 30 || it.trunk < 0.1 || it.trunk > 1.5
      || it.canopyBase >= it.height || it.canopyRadius > it.height)) errors.push(it.id + ' tree out of scale')
    if (it.kind === 'sign' && (it.panelBottom < rules.walkHeadroom || it.height <= it.panelBottom))
      errors.push(it.id + ' sign panel below headroom')
    if (it.kind === 'curb' && (it.height < 0.1 || it.height > 0.2)) errors.push(it.id + ' curb height out of scale')
  }
}

export function check(site, street, terrain) {
  const siteErrors = checkSite(site)
  if (siteErrors.length) return {errors: siteErrors.map(e => 'site: ' + e)}
  const invalid = validate(street)
  if (invalid) return {errors: [invalid]}
  const errors = [], {rules} = street
  const all = solids(site, street), fresh = all.filter(s => !s.existing)
  const reserved = [site.deck, site.water, ...site.sections.flatMap(s => [s.road, s.walk])]
  const parcelOf = r => site.parcels.findIndex(p => inside(r, p))

  // Footprints: on verified parcel land, off roads/terrain features, clear of existing and each other.
  for (const [i, s] of fresh.entries()) {
    if (parcelOf(s.rect) < 0) errors.push(s.id + ' outside parcels')
    if (reserved.some(r => overlap(s.rect, r))) errors.push(s.id + ' crosses a reserved area')
    for (const o of all.filter(o => o.existing)) if (overlap(s.rect, o.rect)) errors.push(s.id + ' overlaps existing ' + o.id)
    for (const o of fresh.slice(0, i)) if (overlap(s.rect, o.rect)) errors.push(s.id + ' overlaps ' + o.id)
  }
  // Rights of way: driveways and paths reach the frontage and stay clear.
  const over = overheads(street)
  for (const c of street.clear) {
    const p = parcelOf(c.rect)
    if (p < 0) { errors.push(c.id + ' outside parcels'); continue }
    if (c.rect[1] !== site.parcels[p][1]) errors.push(c.id + ' does not reach the frontage')
    for (const s of all) if (overlap(s.rect, c.rect)) errors.push(c.id + ' blocked by ' + s.id)
    const headroom = c.kind === 'driveway' ? rules.drivewayHeadroom : rules.walkHeadroom
    for (const o of over) if (o.base < headroom && overheadHits(o, c.rect)) errors.push(c.id + ' headroom blocked by ' + o.id)
    if (!street.surfaces?.materials?.[c.surface]) errors.push(c.id + ' has no paved surface')
  }
  for (const [i, c] of street.clear.entries()) for (const o of street.clear.slice(0, i))
    if (overlap(c.rect, o.rect)) errors.push(c.id + ' overlaps ' + o.id)
  // Canopies: headroom over the shared sidewalk and road, no contact with buildings.
  for (const o of over.filter(o => o.circle)) {
    for (const s of site.sections) {
      if (o.base < rules.walkHeadroom && overheadHits(o, s.walk)) errors.push(o.id + ' canopy below sidewalk headroom')
      if (o.base < rules.drivewayHeadroom && overheadHits(o, s.road)) errors.push(o.id + ' canopy below road headroom')
    }
    for (const b of all.filter(b => b.kind === 'house' || b.kind === 'existing'))
      if (overheadHits(o, b.rect)) errors.push(o.id + ' canopy touches ' + b.id)
  }

  const walking = walkingClearance(site, street)
  for (const w of walking) {
    if (w.intrusions.length) errors.push(w.id + ' walking clearance blocked by ' + w.intrusions.join(', '))
    else if (w.free < rules.minWalkClearance) errors.push(w.id + ' walking clearance ' + w.free + ' m below ' + rules.minWalkClearance)
  }
  const sight = sightlines(site, street)
  for (const s of sight) if (s.blocker)
    errors.push(`${s.driveway} ${s.route} sightline ${s.direction} blocked by ${s.blocker} at ${s.clear + 0.5} m`)

  scale(site, street, errors)

  const light = lighting(site, street)
  for (const v of light) {
    for (const mode of Object.keys(street.quality)) {
      if (v[mode].day.max > rules.dayMaxLampLux) errors.push(`${v.view} ${mode} lamps lit during day`)
      if (v[mode].night.min < rules.nightMinLux) errors.push(`${v.view} ${mode} night minimum ${v[mode].night.min} lux`)
      if (v[mode].night.avg < rules.nightAvgLux) errors.push(`${v.view} ${mode} night average ${v[mode].night.avg} lux`)
    }
    if (v.fast.night.min < rules.fastUltraMinRatio * v.ultra.night.min)
      errors.push(`${v.view} fast/ultra lighting mismatch ${v.fast.night.min} vs ${v.ultra.night.min} lux`)
  }

  const real = realism(site, street, terrain)
  errors.push(...real.errors)

  const walkTop = Math.max(...site.sections.map(s => s.walk[3]))
  const verge = Math.min(...site.parcels.map(p => p[1])) - walkTop
  const hooks = [
    `terrain: lot ground from ${groundSource(street, terrain).source}; proposed contract field, pending integration approval (#2)`,
    `frontage: ${round(verge)} m unassigned verge between sidewalk and parcels; driveway aprons and road-edge curbs need integration`,
    'roads: no curb ramps or road-edge curbs added; road and sidewalk geometry left untouched',
    'lighting: renderer must switch lamps at the sun threshold and cap Fast to the nearest dynamic lights',
    'deck: bridge span has no lamps; lighting there belongs to infrastructure/integration',
    'prop 0: door position unknown, so no front path is assumed for the existing house'
  ]
  const drain = groundSource(street, terrain).drain
  const bases = fresh.map(s => ({id: s.id,
    baseY: round(groundAt(site, drain, (s.rect[0] + s.rect[2]) / 2, (s.rect[1] + s.rect[3]) / 2))}))
  const minWalk = Math.min(...walking.map(w => w.free))
  return {errors, warnings: real.warnings, walking, minWalk, sight, light, hooks, bases,
    grading: real.grading, trees: real.trees, materials: real.materials}
}

export function load(sitePath, streetPath, terrainPath) {
  const out = [JSON.parse(readFileSync(sitePath, 'utf8')), JSON.parse(readFileSync(streetPath, 'utf8'))]
  if (terrainPath && existsSync(terrainPath)) out.push(JSON.parse(readFileSync(terrainPath, 'utf8')))
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const sitePath = process.argv[2] ?? new URL('../fixtures/crossing.json', import.meta.url)
    const streetPath = process.argv[3] ?? new URL('../fixtures/abacus-streetscape.json', import.meta.url)
    const terrainPath = process.argv[4] ?? new URL('../fixtures/terrain.json', import.meta.url)
    const r = check(...load(sitePath, streetPath, terrainPath))
    if (r.errors.length) {
      console.error(r.errors.join('\n'))
      process.exitCode = 1
    } else {
      console.log('PASS synthetic streetscape (fixture only, not game verification)')
      console.log(`smallest walking clearance: ${r.minWalk} m (${r.walking.map(w => w.id + ' ' + w.free).join(', ')})`)
      for (const s of r.sight) console.log(`sightline ${s.driveway} ${s.route} ${s.direction}: clear ${s.clear}/${s.required} m`
        + `, margin ${s.margin} m${s.limitedBySite ? ' (limited by fixture edge)' : ''}`)
      for (const v of r.light) for (const m of ['fast', 'ultra'])
        console.log(`lighting ${v.view} ${m}: day ${v[m].day.max} lux max (${v[m].day.lampsOn} lamps), night min ${v[m].night.min} / avg ${v[m].night.avg} lux (${v[m].night.lampsOn} lamps)`)
      for (const g of r.grading) console.log('grading ' + Object.entries(g).map(([k, v]) => k + '=' + v).join(' '))
      for (const t of r.trees.filter(t => t.rootGap !== undefined)) console.log(`tree ${t.id} ${t.species}: root gap ${t.rootGap} m to ${t.nearestHardscape}`)
      for (const m of r.materials) console.log(`material ${m.name}: albedo ${m.albedo} rough ${m.roughness} metal ${m.metallic}, fast ${m.density.fast} / ultra ${m.density.ultra} px/m`)
      for (const w of r.warnings) console.log('warning ' + w)
      for (const h of r.hooks) console.log('hook ' + h)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
