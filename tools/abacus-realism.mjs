// Abacus.ai environmental realism checks (issue #3): grading against the shared road
// profile, tree species and root zones, shrub beds, and PBR material / texel density.
// Static data checks only; nothing here is rendered or verified in the game.
import { roadElevation } from './abacus-streetscape.mjs'

const round = v => Math.round(v * 1000) / 1000
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const rectDist = ([x, z], r) => Math.hypot(Math.max(r[0] - x, 0, x - r[2]), Math.max(r[1] - z, 0, z - r[3]))

/** Highest and lowest provisional grade under a footprint (profile varies along x only). */
function gradeRange(sections, rect, step = 0.25) {
  let hi = -Infinity, lo = Infinity
  for (let x = rect[0]; x <= rect[2] + 1e-9; x += step) {
    const y = roadElevation(sections, Math.min(x, rect[2]))
    hi = Math.max(hi, y); lo = Math.min(lo, y)
  }
  return [lo, hi]
}

export function grading(site, street, errors, warnings) {
  const g = street.grading, out = []
  for (const h of street.houses) {
    const [lo, hi] = gradeRange(site.sections, h.footprint)
    const doorGrade = roadElevation(site.sections, h.door.x)
    const rise = h.floorY - doorGrade, steps = h.door.steps ?? 0
    const riser = steps ? rise / steps : rise
    if (h.floorY - hi < g.minFloorAboveGrade - 1e-9)
      errors.push(`${h.id} floor ${round(h.floorY - hi)} m above highest grade, needs ${g.minFloorAboveGrade}`)
    if (rise > g.maxRiser && !steps) errors.push(`${h.id} door ${round(rise)} m above grade needs steps`)
    else if (steps && (riser > g.maxRiser + 1e-9 || riser < g.minRiser - 1e-9))
      errors.push(`${h.id} door riser ${round(riser)} m outside ${g.minRiser}-${g.maxRiser} m`)
    out.push({id: h.id, floorY: h.floorY, gradeLow: round(lo), gradeHigh: round(hi), foundationStep: round(hi - lo),
      doorRise: round(rise), steps, riser: round(riser)})
  }
  for (const c of street.clear) {
    const cross = Math.abs(roadElevation(site.sections, c.rect[2]) - roadElevation(site.sections, c.rect[0])) / (c.rect[2] - c.rect[0])
    const max = c.kind === 'path' ? g.pathCrossSlopeMax : g.drivewayCrossSlopeMax
    if (cross > max + 1e-9) warnings.push(`${c.id} cross-slope ${round(cross * 100)}% exceeds ${round(max * 100)}% if parcel ground follows the road profile; needs local regrade once terrain supplies parcel heights (#2)`)
    out.push({id: c.id, crossSlope: round(cross), running: 0})
  }
  return out
}

export function trees(site, street, errors, warnings) {
  const sp = street.species ?? {}, out = []
  const hard = [...street.clear.map(c => ({id: c.id, rect: c.rect})),
    ...street.items.filter(i => i.kind === 'curb').map(i => ({id: i.id, rect: i.rect})),
    ...street.houses.map(h => ({id: h.id, rect: h.footprint})),
    ...site.props.map((rect, i) => ({id: 'prop ' + i, rect})),
    ...site.sections.flatMap(s => [{id: s.id + ' road', rect: s.road}, {id: s.id + ' sidewalk', rect: s.walk}])]
  const buildings = [...street.houses.map(h => ({id: h.id, rect: h.footprint})), ...site.props.map((rect, i) => ({id: 'prop ' + i, rect}))]
  for (const it of street.items.filter(i => i.kind === 'tree' || i.kind === 'shrub')) {
    const s = sp[it.species]
    if (!s) { errors.push(`${it.id} species ${it.species ?? '(none)'} has no reference entry`); continue }
    if (it.height > s.matureHeight[1]) errors.push(`${it.id} height ${it.height} m exceeds ${it.species} mature ${s.matureHeight[1]} m`)
    if (it.kind === 'shrub') { out.push({id: it.id, species: it.species, height: it.height}); continue }
    if (2 * it.canopyRadius > s.matureSpread[1]) errors.push(`${it.id} canopy ${2 * it.canopyRadius} m exceeds ${it.species} mature spread ${s.matureSpread[1]} m`)
    const near = hard.map(h => ({id: h.id, gap: rectDist(it.at, h.rect) - it.trunk / 2})).sort((a, b) => a.gap - b.gap)[0]
    if (near.gap < s.rootClear - 1e-9) errors.push(`${it.id} trunk ${round(near.gap)} m from ${near.id}, root zone needs ${s.rootClear} m`)
    const mature = s.matureSpread[1] / 2
    const future = buildings.filter(b => rectDist(it.at, b.rect) < mature).map(b => b.id)
    if (future.length) warnings.push(`${it.id} mature canopy (${mature} m radius) would reach ${future.join(', ')}; plan pruning or a narrower cultivar`)
    out.push({id: it.id, species: it.species, rootGap: round(near.gap), nearestHardscape: near.id, matureRadius: mature})
  }
  return out
}

/** Every referenced material must exist, be PBR-plausible and meet Fast/Ultra texel density. */
export function materials(street, errors) {
  const mats = street.surfaces.materials, pbr = street.pbr, used = new Map()
  const use = (name, by) => used.set(name, [...(used.get(name) ?? []), by])
  use(street.surfaces.default, 'ground')
  for (const h of street.houses) for (const m of Object.values(h.materials ?? {})) use(m, h.id)
  for (const c of street.clear) use(c.surface, c.id)
  for (const it of street.items) use(it.material ?? street.kindMaterials?.[it.kind], it.id)
  const out = []
  for (const [name, by] of used) {
    const m = mats[name]
    if (!m) { errors.push(`material ${name ?? '(none)'} used by ${by[0]} is not defined`); continue }
    const metal = m.metallic === 1
    if (!(m.roughness >= 0 && m.roughness <= 1)) errors.push(`material ${name} roughness outside 0-1`)
    if (metal ? m.albedo < pbr.metalAlbedoMin : (m.albedo < pbr.dielectricAlbedo[0] || m.albedo > pbr.dielectricAlbedo[1]))
      errors.push(`material ${name} albedo ${m.albedo} not physically plausible for ${metal ? 'metal' : 'dielectric'}`)
    const density = {}
    for (const [mode, q] of Object.entries(street.quality)) {
      density[mode] = Math.round(q.textureSize / m.tile)
      if (density[mode] < q.texelDensity) errors.push(`material ${name} ${mode} texel density ${density[mode]} px/m below ${q.texelDensity}`)
    }
    out.push({name, usedBy: by.length, albedo: m.albedo, roughness: m.roughness, metallic: m.metallic ?? 0, density})
  }
  return out
}

export function realism(site, street) {
  const errors = [], warnings = []
  for (const it of street.items.filter(i => i.kind === 'shrub'))
    if (site.sections.some(s => overlap(it.rect, s.walk))) errors.push(`${it.id} shrub bed on the sidewalk`)
  return {errors, warnings, grading: grading(site, street, errors, warnings), trees: trees(site, street, errors, warnings),
    materials: materials(street, errors)}
}
