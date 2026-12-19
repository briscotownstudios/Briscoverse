// High-speed rail alignment checks for the Silver Brisco Bullet (issue #2),
// owned by the terrain team. Checks a synthetic passenger line across
// synthetic ground: ruling grade and level stations, curve radius against
// cant and cant deficiency, clothoid transition lengths, vertical curves,
// platforms on straight track, earthworks (beyond the limits they become
// viaducts and tunnels, counted rather than failed) and corridor clearance
// from keep-out areas. Hands the terrain and environment teams a 20 m
// centreline, station boxes, structure extents and keep-out conflicts.
// Static geometry only: no train is simulated and nothing here speaks for
// the live game or for real-world railway engineering.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const SAMPLE = 20 // metres between handoff samples along the line
const STEP = 1 // metres per integration and station sampling step
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d + 0 // + 0 turns -0 into 0
const pct = g => round(g * 100, 2) + '%'
const deg = r => r * 180 / Math.PI

// Design formulas. Speed V in km/h; cant E, deficiency I and rail centres C
// in mm, so (E + I) / C is the tilt the train feels as a fraction. 127 is
// 3.6² · 9.81 rounded, which turns V²/R into lateral acceleration in g.
//   R_min = V² / (127 · (E + I) / C)
export const minRadius = (speed, cant, deficiency, railCentres) => speed ** 2 / (127 * (cant + deficiency) / railCentres)
export const supportedSpeed = (radius, cant, deficiency, railCentres) => Math.sqrt(127 * radius * (cant + deficiency) / railCentres)
export const equilibriumCant = (speed, radius, railCentres) => railCentres * speed ** 2 / (127 * radius)
// Transition that ramps cant and deficiency within their rates (mm/s).
export const minTransition = (speed, cant, deficiency, cantRate, deficiencyRate) => speed / 3.6 * Math.max(cant / cantRate, deficiency / deficiencyRate)
// Vertical curve radius that keeps vertical acceleration within `accel` (m/s²).
export const minVerticalRadius = (speed, accel) => (speed / 3.6) ** 2 / accel

// Synthetic ground: a base level plus raised-cosine valleys and ridges whose
// axes run along z, so the height depends on x only.
export function ground(g, x) {
  let y = g.base
  for (const f of g.features ?? []) {
    const d = Math.abs(x - f.x)
    if (d < f.halfWidth) y += (f.type === 'ridge' ? f.height : -f.depth) * (1 + Math.cos(Math.PI * d / f.halfWidth)) / 2
  }
  return y
}

// Curvature along the line: tangents, and for each curve an entry clothoid
// (curvature 0 to 1/R), the circular arc and an exit clothoid. Left turns
// are positive. Each segment carries the heading at its start.
export function segments(plan) {
  const out = []
  let s = 0, th = plan.heading * Math.PI / 180
  const add = (len, k0, k1, element, part) => { out.push({ s0: s, s1: s + len, k0, k1, th, element, part }); s += len; th += (k0 + k1) / 2 * len }
  plan.elements.forEach((e, i) => {
    if (e.type === 'tangent') return add(e.length, 0, 0, i, 'tangent')
    const k = (e.turn === 'left' ? 1 : -1) / e.radius
    if (e.transition) add(e.transition, 0, k, i, 'transition')
    add(e.length, k, k, i, 'arc')
    if (e.transition) add(e.transition, k, 0, i, 'transition')
  })
  return out
}

const segmentAt = (segs, s) => segs.find(q => s <= q.s1) ?? segs.at(-1)
export function headingAt(segs, s) {
  const g = segmentAt(segs, s), u = s - g.s0, len = g.s1 - g.s0
  return g.th + g.k0 * u + (len ? (g.k1 - g.k0) * u * u / (2 * len) : 0)
}
export function curvatureAt(segs, s) {
  const g = segmentAt(segs, s), len = g.s1 - g.s0
  return len ? g.k0 + (g.k1 - g.k0) * (s - g.s0) / len : g.k0
}

// Walk the plan in STEP metres with the exact clothoid heading at each
// midpoint, keeping a point every SAMPLE metres and at the end.
export function centreline(plan, segs = segments(plan)) {
  const length = segs.at(-1).s1, out = [{ s: 0, x: plan.start[0], z: plan.start[1] }]
  let x = plan.start[0], z = plan.start[1]
  for (let s = 0; s < length - 1e-9;) {
    const next = Math.min(length, s + STEP), th = headingAt(segs, (s + next) / 2)
    x += Math.cos(th) * (next - s); z += Math.sin(th) * (next - s); s = next
    if (Math.abs(s / SAMPLE - Math.round(s / SAMPLE)) < 1e-9 || s === length) out.push({ s: round(s, 3), x, z })
  }
  return out
}

// Parabolic vertical curve at each interior PVI, of length radius·|grade
// change| and centred on the PVI, so the grades either side stay exact.
export function verticalCurves(profile) {
  return profile.slice(1, -1).map((p, k) => {
    const a = profile[k], b = profile[k + 2], g1 = (p.y - a.y) / (p.s - a.s), g2 = (b.y - p.y) / (b.s - p.s), length = p.radius * Math.abs(g2 - g1)
    return { at: p.s, y: p.y, g1, g2, radius: p.radius, length, from: p.s - length / 2, to: p.s + length / 2, kind: g2 > g1 ? 'sag' : 'crest' }
  })
}

// Rail level and grade at chainage s.
export function railAt(profile, curves, s) {
  const c = curves.find(c => c.length && s >= c.from && s <= c.to)
  if (c) { const u = s - c.from; return { y: c.y - c.g1 * c.length / 2 + c.g1 * u + (c.g2 - c.g1) * u * u / (2 * c.length), grade: c.g1 + (c.g2 - c.g1) * u / c.length } }
  const j = profile.findIndex(p => p.s > s), i = j < 0 ? profile.length - 2 : Math.max(0, j - 1), a = profile[i], b = profile[i + 1], grade = (b.y - a.y) / (b.s - a.s)
  return { y: a.y + grade * (s - a.s), grade }
}

// Plan geometry helpers for corridor clearance.
const pointSeg = (p, a, b) => {
  const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2)) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz)
}
const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))
const crosses = (p, q, a, b) => orient(p, q, a) * orient(p, q, b) < 0 && orient(a, b, p) * orient(a, b, q) < 0
const inside = ([x, z], poly) => {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, zi] = poly[i], [xj, zj] = poly[j]; if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c }
  return c
}
// Distance from the centreline segment pq to a polygon; 0 if they touch.
const polygonDistance = (p, q, poly) => inside(p, poly) || inside(q, poly) ? 0
  : Math.min(...poly.map((a, i) => { const b = poly[(i + 1) % poly.length]; return crosses(p, q, a, b) ? 0 : Math.min(pointSeg(p, a, b), pointSeg(q, a, b), pointSeg(a, p, q), pointSeg(b, p, q)) }))
const pointAt = (pts, s) => {
  const j = pts.findIndex(p => p.s >= s), i = j < 0 ? pts.length - 1 : Math.max(1, j), a = pts[i - 1], b = pts[i], f = (s - a.s) / (b.s - a.s)
  return [a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f]
}

// Contiguous runs where `excess` is positive, with ends interpolated between samples.
function runs(pts, excess) {
  const out = [], cut = (a, b) => { const ea = excess(a), f = ea / (ea - excess(b)); return { s: a.s + (b.s - a.s) * f, x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f } }
  let open = null
  pts.forEach((p, i) => {
    const e = excess(p)
    if (e > 0 && !open) open = { start: i ? cut(pts[i - 1], p) : p, peak: 0 }
    if (open && e > 0) open.peak = Math.max(open.peak, Math.abs(p.height))
    if (open && (e <= 0 || i === pts.length - 1)) { out.push({ ...open, end: e <= 0 ? cut(pts[i - 1], p) : p }); open = null }
  })
  return out
}

// Reject files missing what the checks need, rather than passing them.
export function validate(line) {
  if (line?.version !== 1 || line.unit !== 'm') throw new Error('rail file: expected version 1 in metres')
  const need = { design: ['speed', 'maxCant', 'maxDeficiency', 'railCentres'], plan: ['start', 'heading', 'elements'], ground: ['base'], corridor: ['width', 'gaugeHalfWidth'],
    limits: ['rulingGrade', 'stationGrade', 'stationMargin', 'stationRadius', 'cantRate', 'deficiencyRate', 'verticalAccel', 'maxCut', 'maxFill'] }
  const missing = []
  for (const [k, fields] of Object.entries(need)) for (const f of fields) if (line[k]?.[f] === undefined) missing.push(`${k}.${f}`)
  for (const k of ['profile', 'stations']) if (!Array.isArray(line[k])) missing.push(k)
  if (missing.length) throw new Error(`rail file is missing ${missing.join(', ')}`)
  const num = v => Number.isFinite(v), pos = v => num(v) && v > 0
  for (const k of need.design) if (!pos(line.design[k])) throw new Error(`design.${k} must be a positive number`)
  for (const k of need.limits) if (!pos(line.limits[k])) throw new Error(`limits.${k} must be a positive number`)
  const { plan, profile } = line
  if (!(Array.isArray(plan.start) && plan.start.length === 2 && plan.start.every(num) && num(plan.heading))) throw new Error('plan.start must be [x, z] and plan.heading a number')
  if (!Array.isArray(plan.elements) || !plan.elements.length) throw new Error('plan.elements must list at least one element')
  plan.elements.forEach((e, i) => {
    if (e?.type === 'tangent' ? !pos(e.length)
      : e?.type !== 'curve' || !pos(e.radius) || !num(e.length) || e.length < 0 || !num(e.transition) || e.transition < 0 || !num(e.cant) || e.cant < 0 || !['left', 'right'].includes(e.turn) || e.length + e.transition <= 0)
      throw new Error(`plan.elements[${i}] must be a tangent {length} or a curve {turn, radius, length, transition, cant}`)
  })
  const length = segments(plan).at(-1).s1
  if (profile.length < 2 || !profile.every(p => num(p?.s) && num(p.y)) || profile.some((p, i) => i && p.s <= profile[i - 1].s)) throw new Error('profile must list at least two PVIs {s, y} in increasing s')
  if (profile[0].s !== 0 || Math.abs(profile.at(-1).s - length) > 1e-6) throw new Error(`profile must run from s=0 to the plan length, s=${round(length, 3)} m`)
  profile.slice(1, -1).forEach((p, i) => { if (!pos(p.radius)) throw new Error(`profile[${i + 1}] needs a vertical curve radius`) })
  for (const f of line.ground.features ?? []) if (!num(f?.x) || !pos(f.halfWidth) || !(f.type === 'ridge' ? pos(f.height) : f.type === 'valley' && pos(f.depth))) throw new Error('ground.features must be ridges {x, height, halfWidth} or valleys {x, depth, halfWidth}')
  line.stations.forEach((st, i) => { if (typeof st?.name !== 'string' || !num(st.at) || !pos(st.platform)) throw new Error(`stations[${i}] needs a name, at and platform length`) })
  for (const k of line.keepOut ?? []) if (!Array.isArray(k?.polygon) || k.polygon.length < 3 || !k.polygon.every(p => Array.isArray(p) && p.length === 2 && p.every(num))) throw new Error(`keep-out "${k?.name}" needs a polygon of at least three [x, z] points`)
  if (!pos(line.corridor.width) || !pos(line.corridor.gaugeHalfWidth)) throw new Error('corridor.width and corridor.gaugeHalfWidth must be positive')
}

export function analyse(line) {
  validate(line)
  const { design: D, plan, profile, corridor: C, limits: L } = line, errors = []
  const segs = segments(plan), length = segs.at(-1).s1, pts = centreline(plan, segs), curves = verticalCurves(profile)
  for (const p of pts) {
    const r = railAt(profile, curves, p.s)
    Object.assign(p, { heading: headingAt(segs, p.s), ground: ground(line.ground, p.x), rail: r.y })
    p.height = p.rail - p.ground
  }

  // 1. Ruling grade between PVIs. Too steep: lengthen it for the same rise.
  const grades = profile.slice(1).map((b, i) => { const a = profile[i]; return { from: a.s, to: b.s, rise: b.y - a.y, grade: (b.y - a.y) / (b.s - a.s) } })
  for (const g of grades) if (Math.abs(g.grade) > L.rulingGrade + 1e-9) {
    const run = g.to - g.from, need = Math.abs(g.rise) / L.rulingGrade
    errors.push(`grade ${pct(g.grade)} from s=${g.from} to s=${g.to} m exceeds the ${pct(L.rulingGrade)} ruling grade: lengthen it from ${round(run, 1)} m to at least ${round(need, 1)} m (+${round(need - run, 1)} m), keeping both levels`)
  }
  const steepest = grades.reduce((a, g) => Math.abs(g.grade) > Math.abs(a.grade) ? g : a, { grade: 0 })

  // 2–3. Curve radius, cant, deficiency and transition length.
  const Rmin = minRadius(D.speed, D.maxCant, D.maxDeficiency, D.railCentres), curveList = []
  let at = 0
  for (const e of plan.elements) {
    const from = at
    at += e.type === 'curve' ? e.length + 2 * e.transition : e.length
    if (e.type !== 'curve') continue
    const name = `curve ${curveList.length + 1} (s=${round(from, 1)}–${round(at, 1)} m)`
    const eq = equilibriumCant(D.speed, e.radius, D.railCentres), deficiency = eq - e.cant
    const transition = minTransition(D.speed, e.cant, Math.min(D.maxDeficiency, Math.max(0, deficiency)), L.cantRate, L.deficiencyRate)
    if (e.radius < Rmin - 1e-9) errors.push(`${name} radius ${e.radius} m is under ${Math.ceil(Rmin)} m for ${D.speed} km/h: it supports ${Math.floor(supportedSpeed(e.radius, D.maxCant, D.maxDeficiency, D.railCentres))} km/h at ${D.maxCant} mm cant and ${D.maxDeficiency} mm deficiency; ease it to at least ${Math.ceil(Rmin)} m`)
    if (e.cant > D.maxCant + 1e-9) errors.push(`${name} cant ${e.cant} mm exceeds ${D.maxCant} mm: reduce it to ${D.maxCant} mm or less`)
    else if (e.radius >= Rmin - 1e-9 && deficiency > D.maxDeficiency + 1e-9) errors.push(`${name} runs ${round(deficiency, 1)} mm cant deficiency at ${D.speed} km/h, over ${D.maxDeficiency} mm: raise the cant from ${e.cant} mm to at least ${Math.ceil(eq - D.maxDeficiency)} mm`)
    if (e.transition < transition - 1e-9) errors.push(`lengthen the transitions of ${name} from ${e.transition} m to at least ${Math.ceil(transition)} m for its ${e.cant} mm cant at ${D.speed} km/h`)
    curveList.push({ from: round(from, 1), to: round(at, 1), turn: e.turn, radius: e.radius, cant: e.cant, equilibriumCant: round(eq, 1), deficiency: round(deficiency, 1), transition: e.transition, minTransition: round(transition, 1) })
  }

  // 4. Vertical curves: radius (and K) for comfort, no overlaps, inside the line.
  const Rv = minVerticalRadius(D.speed, L.verticalAccel)
  curves.forEach((c, i) => {
    if (c.length && c.radius < Rv - 1e-9) errors.push(`${c.kind} curve at PVI s=${c.at} m has radius ${c.radius} m (K ${round(c.radius / 100, 1)}), under ${Math.ceil(Rv)} m for ${D.speed} km/h at ${L.verticalAccel} m/s²: lengthen it from ${round(c.length, 1)} m to at least ${round(Math.ceil(Rv) * Math.abs(c.g2 - c.g1), 1)} m`)
    if (c.from < -1e-9 || c.to > length + 1e-9) errors.push(`vertical curve at PVI s=${c.at} m runs past the end of the line: move the PVI inward`)
    const next = curves[i + 1]
    if (next && c.to > next.from + 1e-9) errors.push(`vertical curves at PVI s=${c.at} and s=${next.at} m overlap by ${round(c.to - next.from, 1)} m: move the PVIs apart or ease the grade change`)
  })

  // 5. Stations: level over platform plus margin; platform on straight track.
  const stations = line.stations.map(st => {
    const from = st.at - st.platform / 2, to = st.at + st.platform / 2, z0 = from - L.stationMargin, z1 = to + L.stationMargin
    if (z0 < 0 || z1 > length) errors.push(`station ${st.name} needs level track from s=${z0} to s=${z1} m, past the line (0–${round(length, 1)} m): move it inward`)
    let steep = { grade: 0, at: z0 }, tight = { radius: Infinity, at: from }
    for (let s = Math.max(0, z0); s <= Math.min(length, z1) + 1e-9; s += STEP) { const g = railAt(profile, curves, s).grade; if (Math.abs(g) > Math.abs(steep.grade) + 1e-12) steep = { grade: g, at: s } }
    for (let s = Math.max(0, from); s <= Math.min(length, to) + 1e-9; s += STEP) { const k = Math.abs(curvatureAt(segs, s)); if (k && 1 / k < tight.radius) tight = { radius: 1 / k, at: s } }
    if (Math.abs(steep.grade) > L.stationGrade + 1e-9) {
      const c = curves.find(c => c.length && c.from < z1 && c.to > z0)
      const fix = c ? `move the vertical curve at PVI s=${c.at} m at least ${c.at >= st.at ? round(z1 - c.from, 1) + ' m later' : round(c.to - z0, 1) + ' m earlier'}` : `flatten the grade there to ${pct(L.stationGrade)} or less`
      errors.push(`station ${st.name} is on a ${pct(steep.grade)} grade at s=${steep.at} m; keep it within ${pct(L.stationGrade)} from s=${z0} to s=${z1} m (platform plus ${L.stationMargin} m each end): ${fix}`)
    }
    if (tight.radius < L.stationRadius - 1e-9) errors.push(`platform of station ${st.name} is on a ${round(tight.radius)} m radius at s=${tight.at} m: put it on tangent track or a radius of at least ${L.stationRadius} m`)
    const th = headingAt(segs, st.at), nx = -Math.sin(th), nz = Math.cos(th), w = C.width / 2, a = pointAt(pts, Math.max(0, from)), b = pointAt(pts, Math.min(length, to))
    return { name: st.name, from, to, rail: round(railAt(profile, curves, st.at).y, 2), heading: round(deg(th), 3), steepest: pct(steep.grade), radius: Number.isFinite(tight.radius) ? round(tight.radius) : null,
      corners: [[a[0] + nx * w, a[1] + nz * w], [b[0] + nx * w, b[1] + nz * w], [b[0] - nx * w, b[1] - nz * w], [a[0] - nx * w, a[1] - nz * w]].map(p => p.map(v => round(v, 2))) }
  })

  // 6. Earthworks: beyond maxFill a viaduct, beyond maxCut a tunnel. Reported and counted, not failed.
  const viaducts = runs(pts, p => p.height - L.maxFill), tunnels = runs(pts, p => -p.height - L.maxCut)
  const within = (list, s) => list.some(r => s >= r.start.s - 1e-9 && s <= r.end.s + 1e-9)
  for (const p of pts) p.on = within(viaducts, p.s) ? 'viaduct' : within(tunnels, p.s) ? 'tunnel' : 'earthworks'
  const earth = pts.filter(p => p.on === 'earthworks')
  const extent = key => r => ({ from: round(r.start.s, 1), to: round(r.end.s, 1), length: round(r.end.s - r.start.s, 1), [key]: round(r.peak, 2), start: [round(r.start.x, 2), round(r.start.z, 2)], end: [round(r.end.x, 2), round(r.end.z, 2)] })

  // 7. Corridor: the gauge fits it, and its edges stay out of every keep-out.
  const half = C.width / 2, conflicts = [], keepOut = []
  if (C.gaugeHalfWidth > half + 1e-9) errors.push(`structure gauge half-width ${C.gaugeHalfWidth} m does not fit the ${C.width} m corridor: widen it to at least ${2 * C.gaugeHalfWidth} m`)
  for (const k of line.keepOut ?? []) {
    let near = { d: Infinity, at: 0 }, from = null, to = null
    for (let i = 1; i < pts.length; i++) {
      const d = polygonDistance([pts[i - 1].x, pts[i - 1].z], [pts[i].x, pts[i].z], k.polygon)
      if (d < near.d) near = { d, at: pts[i - 1].s }
      if (d < half - 1e-9) { from ??= pts[i - 1].s; to = pts[i].s }
    }
    keepOut.push({ name: k.name, clearance: round(near.d - half, 1), near: near.at })
    if (from === null) continue
    conflicts.push({ name: k.name, from, to, depth: round(half - near.d, 1) })
    errors.push(near.d === 0 ? `the line crosses keep-out "${k.name}" from s=${from} to s=${to} m: reroute around it with the ${C.width} m corridor clear`
      : `corridor enters keep-out "${k.name}" by ${round(half - near.d, 1)} m from s=${from} to s=${to} m: shift the alignment at least ${round(half - near.d, 1)} m away from it`)
  }

  const handoff = {
    owner: 'terrain', sample: SAMPLE, corridor: { width: C.width, gaugeHalfWidth: C.gaugeHalfWidth },
    centreline: pts.map(p => ({ s: p.s, x: round(p.x, 2), z: round(p.z, 2), heading: round(deg(p.heading), 3), ground: round(p.ground, 2), rail: round(p.rail, 2), height: round(p.height, 2), on: p.on })),
    stations: stations.map(({ name, from, to, rail, heading, corners }) => ({ name, from, to, rail, heading, corners })),
    viaducts: viaducts.map(extent('maxHeight')), tunnels: tunnels.map(extent('maxDepth')), keepOutConflicts: conflicts
  }
  return {
    errors, length: round(length, 1), speed: D.speed,
    radius: { formula: 'R_min = V² / (127 · (E + I) / C)', min: round(Rmin, 1), tightest: curveList.length ? Math.min(...curveList.map(c => c.radius)) : null, curves: curveList },
    grades: { ruling: pct(L.rulingGrade), steepest: pct(steepest.grade), list: grades.map(g => ({ from: g.from, to: g.to, grade: pct(g.grade) })) },
    verticalCurves: { minRadius: round(Rv, 1), minK: round(Rv / 100, 1), curves: curves.filter(c => c.length).map(c => ({ at: c.at, kind: c.kind, radius: c.radius, K: round(c.radius / 100, 1), from: round(c.from, 1), to: round(c.to, 1) })) },
    stations: stations.map(({ corners, ...st }) => st),
    earthworks: { maxFill: round(Math.max(0, ...earth.map(p => p.height)), 2), maxCut: round(Math.max(0, ...earth.map(p => -p.height)), 2), viaducts: viaducts.length, tunnels: tunnels.length },
    keepOut, handoff
  }
}

// Plan above the profile, as standalone SVG (generated, keep untracked).
export function svg(line, report) {
  const W = 900, P = 50, h = report.handoff, pts = h.centreline, colour = report.errors.length ? '#c0392b' : '#2563eb'
  const all = [...pts.map(p => [p.x, p.z]), ...(line.keepOut ?? []).flatMap(k => k.polygon)], xs = all.map(p => p[0]), zs = all.map(p => p[1])
  const pad = 200, x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, z0 = Math.min(...zs) - pad, z1 = Math.max(...zs) + pad
  const sc = (W - 2 * P) / (x1 - x0), planH = (z1 - z0) * sc, X = x => round(P + (x - x0) * sc, 1), Z = z => round(P + planH - (z - z0) * sc, 1)
  const ys = pts.flatMap(p => [p.ground, p.rail]), y0 = Math.floor(Math.min(...ys) - 5), y1 = Math.ceil(Math.max(...ys) + 5)
  const top = P * 2 + planH, profH = 240, Ps = s => round(P + s / report.length * (W - 2 * P), 1), Py = y => round(top + profH - (y - y0) / (y1 - y0) * profH, 1)
  const exaggerate = round((profH / (y1 - y0)) / ((W - 2 * P) / report.length), 0)
  const poly = (a, attrs) => `<polyline fill="none" ${attrs} points="${a.map(p => p.join(',')).join(' ')}"/>`
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${round(top + profH + P + 20, 0)}" font-family="system-ui,sans-serif" font-size="12">`, `<rect width="100%" height="100%" fill="#fff"/>`]
  parts.push(`<text x="${P}" y="${P - 18}" font-weight="600">Silver Brisco Bullet (synthetic) · plan, true scale · ${round(report.length / 1000, 1)} km at ${report.speed} km/h · R_min ${report.radius.min} m</text>`)
  for (const k of line.keepOut ?? []) parts.push(`<polygon points="${k.polygon.map(([x, z]) => `${X(x)},${Z(z)}`).join(' ')}" fill="#f4d9cf" stroke="#c0735a"/><text x="${X(Math.min(...k.polygon.map(p => p[0]))) + 3}" y="${Z(Math.max(...k.polygon.map(p => p[1]))) + 14}" fill="#8a4b37">${k.name}</text>`)
  parts.push(poly(pts.map(p => [X(p.x), Z(p.z)]), `stroke="${colour}" stroke-width="2"`))
  for (const [list, c] of [[h.viaducts, '#d97706'], [h.tunnels, '#4b5563']]) for (const r of list) parts.push(poly(pts.filter(p => p.s >= r.from && p.s <= r.to).map(p => [X(p.x), Z(p.z)]), `stroke="${c}" stroke-width="5"`))
  for (const st of h.stations) parts.push(`<polygon points="${st.corners.map(([x, z]) => `${X(x)},${Z(z)}`).join(' ')}" fill="#111" stroke="#111" stroke-width="3"/><text x="${X(st.corners[3][0])}" y="${Z(st.corners[3][1]) + 16}">${st.name}</text>`)
  parts.push(`<text x="${P}" y="${top - 12}" font-weight="600">Profile along the line (vertical ${exaggerate}x) · steepest ${report.grades.steepest} · ${report.earthworks.viaducts} viaduct(s), ${report.earthworks.tunnels} tunnel(s)</text>`)
  parts.push(poly(pts.map(p => [Ps(p.s), Py(p.ground)]), 'stroke="#6b8f5a" stroke-dasharray="5 3" stroke-width="1.5"'), poly(pts.map(p => [Ps(p.s), Py(p.rail)]), `stroke="${colour}" stroke-width="2"`))
  for (const [list, c, label] of [[h.viaducts, '#d97706', 'viaduct'], [h.tunnels, '#4b5563', 'tunnel']]) for (const r of list) parts.push(poly(pts.filter(p => p.s >= r.from && p.s <= r.to).map(p => [Ps(p.s), Py(p.rail)]), `stroke="${c}" stroke-width="5"`), `<text x="${Ps((r.from + r.to) / 2)}" y="${Py(Math.max(...pts.filter(p => p.s >= r.from && p.s <= r.to).map(p => Math.max(p.rail, p.ground)))) - 8}" text-anchor="middle" fill="${c}">${label} ${r.length} m</text>`)
  for (const st of h.stations) parts.push(`<rect x="${Ps(st.from)}" y="${Py(st.rail) - 6}" width="${round(Ps(st.to) - Ps(st.from), 1)}" height="6" fill="#111"/><text x="${Ps((st.from + st.to) / 2)}" y="${Py(st.rail) + 18}" text-anchor="middle">${st.name}</text>`)
  parts.push(`<text x="${P}" y="${round(top + profH + 30, 0)}" fill="#555">Solid: rail · dashed green: ground · orange: viaduct · grey: tunnel · black: stations · ${report.errors.length ? report.errors.length + ' finding(s)' : 'PASS'} · synthetic fixture only</text></svg>`)
  return parts.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), json = args.includes('--json'), at = args.indexOf('--svg')
    const file = args.find((a, i) => !a.startsWith('--') && !(at >= 0 && i === at + 1)) ?? resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/rail.json')
    const line = JSON.parse(readFileSync(file, 'utf8')), report = analyse(line)
    if (at >= 0) writeFileSync(args[at + 1], svg(line, report))
    if (json) console.log(JSON.stringify(report, null, 2))
    else if (report.errors.length) { console.log('FAIL synthetic rail alignment'); for (const e of report.errors) console.log('- ' + e) }
    else console.log(`PASS synthetic rail alignment: ${round(report.length / 1000, 1)} km at ${report.speed} km/h, R_min ${report.radius.min} m (tightest ${report.radius.tightest ?? '∞'} m), steepest ${report.grades.steepest}, ${report.stations.length} stations level on tangent, ${report.earthworks.viaducts} viaduct(s), ${report.earthworks.tunnels} tunnel(s), keep-outs clear by ${Math.min(...report.keepOut.map(k => k.clearance))} m`)
    if (report.errors.length) process.exitCode = 1
  } catch (e) {
    console.error('ERROR ' + e.message)
    process.exitCode = 2
  }
}
