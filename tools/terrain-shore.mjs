// Shoreline checks for a synthetic island or lake (issue #2). Terrain owns
// landforms and water boundaries, so this checks where land meets water: the
// shoreline closes without crossing itself; beaches, banks and quays keep
// their slopes and freeboard; land and water stay clear of depth-buffer
// flicker at the required view distance; the water sheet's edge doesn't
// float; and water doesn't show on land. It hands the typed segments, the
// setback line and the beach extents to dock-layout and the environment team.
// Static geometry only: nothing is rendered on a GPU, and nothing here speaks
// for the live game or for real-world coastal engineering.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const EPS = 1e-9
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d + 0 // + 0 turns -0 into 0
const up = (n, d = 3) => Math.ceil(n * 10 ** d - 1e-6) / 10 ** d + 0 // "at least" values round up
const down = (n, d = 1) => Math.floor(n * 10 ** d + 1e-6) / 10 ** d + 0 // "only to" values round down
const ratio = (s, f = round) => '1:' + f(1 / s, 2)
const pair = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite)
const pt = p => `(${round(p[0], 2)}, ${round(p[1], 2)})`
const len = s => Math.hypot(s.to[0] - s.from[0], s.to[1] - s.from[1])
const dir = s => [(s.to[0] - s.from[0]) / len(s), (s.to[1] - s.from[1]) / len(s)]
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
const ringArea = pts => pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1] }, 0) / 2

// Profile fields each shoreline type needs.
export const TYPES = { beach: ['edge', 'slope', 'top'], bank: ['edge', 'slope', 'top'], quay: ['deck', 'foot'] }

// Reject files missing what the checks need, rather than passing them.
export function validate(site) {
  if (site?.version !== 1 || site.unit !== 'm') throw new Error('shore file must be version 1 in metres')
  const missing = [], num = (v, name) => { if (!Number.isFinite(v)) missing.push(name) }
  for (const k of ['waterLevel', 'sheetOverlap', 'setback']) num(site[k], k)
  const need = { bed: ['slope', 'floor'], camera: ['near', 'far', 'depthBits', 'requiredView'], limits: ['beachSlope', 'bankSlope', 'quayFreeboard', 'freeboard', 'flickerBand', 'edgeGap', 'leak'] }
  for (const [k, fields] of Object.entries(need)) for (const f of fields) num(site[k]?.[f], `${k}.${f}`)
  const views = site.camera?.viewDistances
  if (!Array.isArray(views) || !views.length || !views.every(Number.isFinite)) missing.push('camera.viewDistances')
  if (!['island', 'lake'].includes(site.body)) missing.push('body (island or lake)')
  const shore = site.shoreline
  if (!Array.isArray(shore) || shore.length < 3) missing.push('shoreline (3 or more segments)')
  else shore.forEach((s, i) => {
    const name = typeof s?.id === 'string' && s.id ? s.id : (missing.push(`shoreline[${i}].id`), `shoreline[${i}]`)
    if (!TYPES[s?.type]) missing.push(`${name}.type (beach, bank or quay)`)
    else for (const f of TYPES[s.type]) num(site.profiles?.[s.type]?.[f], `profiles.${s.type}.${f}`)
    for (const end of ['from', 'to']) if (!pair(s?.[end])) missing.push(`${name}.${end}`)
  })
  if (missing.length) throw new Error(`shore file is missing ${[...new Set(missing)].join(', ')}`)
  const bad = [], { bed, camera: c, limits: L } = site
  for (const type of new Set(shore.map(s => s.type))) {
    const p = site.profiles[type]
    if (type === 'quay') {
      if (!(p.deck > p.foot)) bad.push('profiles.quay.deck must be above its foot')
      if (!(bed.floor < p.foot)) bad.push('bed.floor must lie below the quay foot')
    } else {
      if (!(p.slope > 0)) bad.push(`profiles.${type}.slope must be positive`)
      if (!(p.top > p.edge)) bad.push(`profiles.${type}.top must be above its edge`)
      if (!(bed.floor < p.edge)) bad.push(`bed.floor must lie below the ${type} edge`)
    }
  }
  if (!(bed.slope > 0)) bad.push('bed.slope must be positive')
  if (!(bed.floor < site.waterLevel)) bad.push('bed.floor must lie below the water')
  if (!(c.near > 0 && c.far > c.near)) bad.push('camera needs 0 < near < far')
  if (!(Number.isInteger(c.depthBits) && c.depthBits >= 8 && c.depthBits <= 32)) bad.push('camera.depthBits must be a whole number from 8 to 32')
  for (const d of new Set([...views, c.requiredView])) if (!(d > c.near && d <= c.far)) bad.push(`view distance ${d} m lies outside the near and far planes`)
  if (!(L.beachSlope > 0 && L.bankSlope > 0)) bad.push('slope limits must be positive')
  if (!(site.setback >= 0)) bad.push('setback must not be negative')
  for (const s of shore) if (len(s) < EPS) bad.push(`${s.id} has no length`)
  if (bad.length) throw new Error(`shore file is invalid: ${bad.join('; ')}`)
}

// Ground across the shoreline as a polyline of [d, y]: d is metres inland
// (negative under the water) and y an absolute height. The bed falls seaward
// at bed.slope to bed.floor; a quay wall is two points at d = 0. The ground
// is flat beyond both ends.
export function section(site, type) {
  const p = site.profiles[type], { slope, floor } = site.bed
  if (type === 'quay') return [[(floor - p.foot) / slope, floor], [0, p.foot], [0, p.deck]]
  return [[(floor - p.edge) / slope, floor], [0, p.edge], [(p.top - p.edge) / p.slope, p.top]]
}

// Ground height at d. On a wall, the land side.
export function groundAt(poly, d) {
  let i = -1
  for (let k = 0; k < poly.length; k++) if (poly[k][0] <= d) i = k
  if (i < 0) return poly[0][1]
  if (i === poly.length - 1) return poly[i][1]
  const [d0, y0] = poly[i], [d1, y1] = poly[i + 1]
  return y0 + (y1 - y0) * (d - d0) / (d1 - d0)
}

// Metres of [lo, hi] where the ground lies strictly between heights a and b.
// Exact on the polyline; walls have no width.
export function widthBetween(poly, lo, hi, a, b) {
  const pts = [[Math.min(lo, poly[0][0]), poly[0][1]], ...poly, [Math.max(hi, poly.at(-1)[0]), poly.at(-1)[1]]]
  let total = 0
  for (let i = 1; i < pts.length; i++) {
    const [d0, y0] = pts[i - 1], [d1, y1] = pts[i], s = Math.max(d0, lo), e = Math.min(d1, hi)
    if (e <= s) continue
    const ys = y0 + (y1 - y0) * (s - d0) / (d1 - d0), ye = y0 + (y1 - y0) * (e - d0) / (d1 - d0)
    if (ys === ye) { if (ys > a && ys < b) total += e - s; continue }
    const t1 = (a - ys) / (ye - ys), t2 = (b - ys) / (ye - ys)
    total += Math.max(0, Math.min(1, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2))) * (e - s)
  }
  return total
}

// First d, coming in from the water, where the ground reaches height y.
// The profiles only rise landward, so this is unique. Null if it never does.
export function reach(poly, y) {
  if (poly[0][1] >= y) return -Infinity
  for (let i = 1; i < poly.length; i++) if (poly[i][1] >= y) {
    const [d0, y0] = poly[i - 1], [d1, y1] = poly[i]
    return d1 === d0 ? d1 : d0 + (d1 - d0) * (y - y0) / (y1 - y0)
  }
  return null
}

// Depth-buffer resolution at view distance d for a standard perspective
// buffer: d²(far − near) / (far · near · 2^bits), about d² / (near · 2^bits).
export const resolution = (c, d) => d * d * (c.far - c.near) / (c.far * c.near * 2 ** c.depthBits)
const distanceFor = (c, r) => Math.sqrt(r * c.far * c.near * 2 ** c.depthBits / (c.far - c.near))
const nearFor = (c, d, r) => d * d * c.far / (r * c.far * 2 ** c.depthBits + d * d)

// Largest depth step at which a band stays within the limit (bisection).
function largest(band, limit) {
  let lo = 0, hi = 1e4
  if (band(hi) <= limit) return Infinity
  for (let k = 0; k < 100; k++) { const mid = (lo + hi) / 2; if (band(mid) <= limit) lo = mid; else hi = mid }
  return lo
}

// Where two segments touch or cross; null if they don't.
function meet(p1, p2, q1, q2) {
  const d1 = cross(q1, q2, p1), d2 = cross(q1, q2, p2), d3 = cross(p1, p2, q1), d4 = cross(p1, p2, q2)
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) {
    const t = d1 / (d1 - d2)
    return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t]
  }
  const on = (a, b, p) => p[0] >= Math.min(a[0], b[0]) - EPS && p[0] <= Math.max(a[0], b[0]) + EPS && p[1] >= Math.min(a[1], b[1]) - EPS && p[1] <= Math.max(a[1], b[1]) + EPS
  for (const [d, p, a, b] of [[d1, p1, q1, q2], [d2, p2, q1, q2], [d3, q1, p1, p2], [d4, q2, p1, p2]]) if (Math.abs(d) <= EPS && on(a, b, p)) return p
  return null
}

// Segments of a ring that cross, touch, or run back along a neighbour.
function crossings(segs) {
  const out = [], n = segs.length
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const a = segs[i], b = segs[j]
    if (j === i + 1 || (i === 0 && j === n - 1)) {
      // Neighbours share a joint; they must not double back along one line.
      const [p, q] = j === i + 1 ? [a, b] : [b, a], u = dir(p), v = dir(q)
      if (Math.abs(cross(p.from, p.to, q.to)) <= EPS * len(p) * len(q) && u[0] * v[0] + u[1] * v[1] < 0) out.push({ a: p, b: q, at: p.to, back: true })
      continue
    }
    const at = meet(a.from, a.to, b.from, b.to)
    if (at) out.push({ a, b, at })
  }
  return out
}

// The ring offset `distance` metres along each segment's normal, with mitred
// corners. Straight-on joints keep the shared point.
export function offsetLine(segs, normals, distance) {
  return segs.map((s, i) => {
    const p = segs.at(i - 1), np = normals.at(i - 1), n = normals[i], u = dir(p), v = dir(s)
    const P = [p.from[0] + np[0] * distance, p.from[1] + np[1] * distance], Q = [s.from[0] + n[0] * distance, s.from[1] + n[1] * distance]
    const den = u[0] * v[1] - u[1] * v[0]
    if (Math.abs(den) < EPS) return Q
    const t = ((Q[0] - P[0]) * v[1] - (Q[1] - P[1]) * v[0]) / den
    return [P[0] + u[0] * t, P[1] + u[1] * t]
  })
}

export function analyse(site) {
  validate(site)
  const { shoreline: segs, limits: L, camera, waterLevel: w, sheetOverlap: o, setback: S } = site
  const found = { closure: [], slopes: [], freeboard: [], flicker: [], edge: [], leak: [] }
  // 1. Closure and simplicity: each segment starts where the last one ended,
  // and no segment crosses, touches or doubles back over another.
  segs.forEach((a, i) => {
    const b = segs[(i + 1) % segs.length], gap = Math.hypot(b.from[0] - a.to[0], b.from[1] - a.to[1])
    if (gap > EPS) found.closure.push(`close the ${round(gap)} m gap between ${a.id}, ending at ${pt(a.to)}, and ${b.id}, starting at ${pt(b.from)}`)
  })
  const closed = !found.closure.length, crossed = crossings(segs), simple = !crossed.length
  for (const c of crossed) found.closure.push(c.back
    ? `${c.b.id} doubles back over ${c.a.id} from ${pt(c.at)}: remove the overlap`
    : `${c.a.id} and ${c.b.id} cross at ${pt(c.at)}: move their ends so the shoreline does not cross itself`)
  // Land lies inside an island and outside a lake, in either winding order.
  const signed = ringArea(segs.map(s => s.from)), side = (signed > 0 ? 1 : -1) * (site.body === 'island' ? 1 : -1)
  const normals = segs.map(s => { const u = dir(s); return [-u[1] * side, u[0] * side] })
  const sections = {}
  for (const s of segs) sections[s.type] ??= section(site, s.type)
  const rows = segs.map(s => {
    const poly = sections[s.type], p = site.profiles[s.type], quay = s.type === 'quay'
    const top = (quay ? p.deck : p.top) - w, waterline = reach(poly, w), drowned = waterline === null || waterline > EPS
    const row = { id: s.id, type: s.type, length: round(len(s), 2), waterline: waterline === null ? null : round(waterline, 2) }
    // 2. Slopes by type: walkable beaches, stable banks, quay decks clear of the water.
    if (quay) {
      row.deck = round(top)
      if (top < L.quayFreeboard - EPS) found.slopes.push(`raise ${s.id} deck from ${round(top)} m to at least ${L.quayFreeboard} m above the water (+${up(L.quayFreeboard - top)} m)`)
    } else {
      const limit = s.type === 'beach' ? L.beachSlope : L.bankSlope, width = (p.top - p.edge) / p.slope
      Object.assign(row, { slope: ratio(p.slope), width: round(width, 2), top: round(top) })
      if (p.slope > limit + EPS) found.slopes.push(`${s.id} slope ${ratio(p.slope)} is steeper than the ${ratio(limit)}${s.type === 'beach' ? ' walkable' : ''} limit: widen it from ${round(width, 2)} m to at least ${up((p.top - p.edge) / limit, 2)} m, keeping its top ${round(top)} m above the water`)
    }
    // 3. Freeboard: inland of the setback, land stays clear of the water. Beaches are exempt.
    if (s.type !== 'beach') {
      const low = Math.min(groundAt(poly, S), ...poly.filter(q => q[0] > S).map(q => q[1])) - w
      row.freeboard = round(low)
      if (low < L.freeboard - EPS) {
        const steeper = quay ? Infinity : (L.freeboard + w - p.edge) / S
        found.freeboard.push(top < L.freeboard - EPS
          ? `raise ${s.id} ${quay ? 'deck' : 'top'} from ${round(top)} m to at least ${L.freeboard} m above the water, for freeboard inland of the ${S} m setback`
          : `${s.id} stands ${round(low)} m above the water at the ${S} m setback, under the ${L.freeboard} m freeboard: ${steeper <= L.bankSlope + EPS ? `steepen it from ${ratio(p.slope)} to at least ${ratio(steeper, down)}, or ` : ''}move the setback inland from ${S} m to at least ${up((L.freeboard + w - p.edge) / p.slope, 2)} m`)
      }
    }
    // 4. Depth flicker: where the sheet and the ground lie within one depth
    // step of each other they fight for the same pixels. The sheet runs from
    // the open water to sheetOverlap; the open bed beyond the floor is not counted.
    const band = r => widthBetween(poly, poly[0][0], o, w - r, w + r)
    const rMax = largest(band, L.flickerBand), need = band(resolution(camera, camera.requiredView))
    const freeTo = Math.min(camera.far, distanceFor(camera, rMax))
    row.flicker = { bands: camera.viewDistances.map(d => ({ view: d, band: round(band(resolution(camera, d))) })), atRequired: round(need), flickerFreeTo: down(freeTo) }
    if (need > L.flickerBand + EPS) found.flicker.push(`${s.id}: land and water flicker across a ${round(need)} m band at ${camera.requiredView} m, over ${L.flickerBand} m (flicker-free only to ${down(freeTo)} m): ${rMax > 0 ? `raise the near plane from ${camera.near} m to at least ${up(nearFor(camera, camera.requiredView, rMax))} m, or steepen the ground and bed where they meet the water` : 'move the ground off the water level'}`)
    // 5. Edge overhang: the sheet's edge must not float over lower ground,
    // unless it is tucked under land that stands above the water there.
    const under = groundAt(poly, o) - w
    row.sheetEdge = { overlap: o, gap: round(Math.max(0, -under)), tuckedBy: round(Math.max(0, under)) }
    if (-under > L.edgeGap + EPS) found.edge.push(`${s.id}: the water sheet's edge floats ${round(-under)} m above the ground ${o > 0 ? `${o} m inland` : o < 0 ? `${-o} m short of the shoreline` : 'at the shoreline'}: ${drowned
      ? `raise the ground at the shoreline by at least ${up(w - groundAt(poly, 0))} m`
      : `extend sheetOverlap from ${o} m to at least ${up(reach(poly, w - L.edgeGap), 2)} m (positive tucks it under the land)`}`)
    // 6. Leak: within its overlap the sheet must stay under the land, or
    // water shows on land.
    const wet = o > 0 ? widthBetween(poly, 0, o, -Infinity, w) : 0
    const deep = o > 0 ? w - Math.min(groundAt(poly, 0), groundAt(poly, o), ...poly.filter(q => q[0] > 0 && q[0] < o).map(q => q[1])) : 0
    row.leak = { width: round(wet), depth: round(Math.max(0, deep)) }
    if (wet > L.leak + EPS) found.leak.push(`${s.id}: water shows ${round(wet)} m onto the land, up to ${round(deep)} m deep: raise the ground there by at least ${up(deep)} m${waterline > EPS ? `, or move the shoreline ${up(waterline, 2)} m inland to the waterline` : ''}`)
    return row
  })
  // The setback line, for the freeboard rule and the other teams. Only a
  // closed, simple shoreline has one.
  let setback = null
  if (closed && simple) {
    const line = offsetLine(segs, normals, S), area = ringArea(line)
    const folded = crossings(line.map((p, i) => ({ from: p, to: line[(i + 1) % line.length] })).filter(e => len(e) > EPS)).length
      || (S > 0 && (area * signed <= 0 || (site.body === 'island') !== (Math.abs(area) < Math.abs(signed))))
    if (folded) found.freeboard.push(`the ${S} m setback line folds over itself: reduce the setback or widen the land`)
    setback = { distance: S, folded: Boolean(folded), line: line.map(p => p.map(v => round(v))) }
  }
  const handoff = {
    body: site.body, waterLevel: w, sheetOverlap: o,
    segments: segs.map((s, i) => {
      const p = site.profiles[s.type]
      return { id: s.id, type: s.type, from: s.from, to: s.to, length: round(len(s), 2), landward: normals[i].map(v => round(v, 4)),
        ...(s.type === 'quay' ? { deck: p.deck, wallFoot: p.foot, depthAtWall: round(w - p.foot) } : { groundAtShoreline: p.edge, top: p.top, width: round((p.top - p.edge) / p.slope, 2) }) }
    }),
    setback,
    beaches: segs.flatMap((s, i) => {
      if (s.type !== 'beach') return []
      const p = site.profiles.beach, width = (p.top - p.edge) / p.slope, [nx, nz] = normals[i], back = q => [round(q[0] + nx * width), round(q[1] + nz * width)]
      return [{ id: s.id, from: s.from, to: s.to, width: round(width, 2), slope: ratio(p.slope), heights: [p.edge, p.top], extent: [s.from, s.to, back(s.to), back(s.from)] }]
    })
  }
  return {
    body: site.body, closed, simple, perimeter: round(segs.reduce((a, s) => a + len(s), 0), 2), area: round(Math.abs(signed), 1),
    camera: { resolution: camera.viewDistances.map(d => ({ view: d, metres: round(resolution(camera, d), 4) })), requiredView: camera.requiredView, flickerFreeTo: Math.min(...rows.map(r => r.flicker.flickerFreeTo)) },
    checks: Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.length])),
    segments: rows, errors: Object.values(found).flat(), handoff
  }
}

// One line for a passing shoreline.
export function summary(site, report) {
  const rows = report.segments, kinds = [...new Set(rows.map(r => r.type))].map(t => {
    const r = rows.find(x => x.type === t)
    return t === 'quay' ? `quay deck ${r.deck} m above water` : `${t} ${r.slope}`
  })
  const board = rows.filter(r => r.freeboard !== undefined).map(r => r.freeboard)
  return `PASS synthetic shoreline: ${site.body} of ${rows.length} segments, closed and simple (${report.perimeter} m); ${kinds.join(', ')}; `
    + (board.length ? `at least ${Math.min(...board)} m freeboard past the ${site.setback} m setback; ` : '')
    + `flicker-free to ${report.camera.flickerFreeTo} m (needs ${report.camera.requiredView} m); `
    + `sheet edge ${rows.every(r => r.sheetEdge.tuckedBy > 0) ? 'tucked under all ' + rows.length : 'within ' + site.limits.edgeGap + ' m of the ground'}; no leaks`
}

// Plan of the shoreline above a cross-section of each type, as standalone SVG.
export function svg(site, report) {
  const W = 900, P = 40, segs = site.shoreline, w = site.waterLevel, colour = { beach: '#c99a2e', bank: '#5f8f4e', quay: '#444' }
  const all = segs.flatMap(s => [s.from, s.to]).concat(report.handoff.setback?.line ?? [])
  const x0 = Math.min(...all.map(p => p[0])) - 12, x1 = Math.max(...all.map(p => p[0])) + 12, z0 = Math.min(...all.map(p => p[1])) - 12, z1 = Math.max(...all.map(p => p[1])) + 12
  const sx = Math.min((W - 2 * P) / (x1 - x0), 320 / (z1 - z0)), planH = (z1 - z0) * sx
  const X = x => round(P + (x - x0) * sx, 1), Z = z => round(P + planH - (z - z0) * sx, 1), ring = pts => pts.map(p => `${X(p[0])},${Z(p[1])}`).join(' ')
  const island = site.body === 'island', land = '#eef0e2', water = '#cfe6f3'
  const types = [...new Set(segs.map(s => s.type))], pw = (W - 2 * P - 20 * (types.length - 1)) / types.length, ph = 170, top = 2 * P + planH + 10, H = top + ph + 50
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${round(H, 1)}" font-family="system-ui,sans-serif" font-size="12">`, `<rect width="100%" height="100%" fill="#fff"/>`]
  parts.push(`<text x="${P}" y="${P - 14}" font-weight="600">Plan · synthetic ${site.body} · ${report.perimeter} m of shoreline · dashed: ${site.setback} m setback · shaded: beach extents</text>`)
  parts.push(`<rect x="${X(x0)}" y="${Z(z1)}" width="${round((x1 - x0) * sx, 1)}" height="${round(planH, 1)}" fill="${island ? water : land}"/>`, `<polygon points="${ring(segs.map(s => s.from))}" fill="${island ? land : water}"/>`)
  for (const b of report.handoff.beaches) parts.push(`<polygon points="${ring(b.extent)}" fill="#f3e3b5"/>`)
  if (report.handoff.setback) parts.push(`<polygon points="${ring(report.handoff.setback.line)}" fill="none" stroke="#c0735a" stroke-dasharray="5 3"/>`)
  report.handoff.segments.forEach(s => {
    const mx = (s.from[0] + s.to[0]) / 2 + s.landward[0] * 8, mz = (s.from[1] + s.to[1]) / 2 + s.landward[1] * 8
    parts.push(`<line x1="${X(s.from[0])}" y1="${Z(s.from[1])}" x2="${X(s.to[0])}" y2="${Z(s.to[1])}" stroke="${colour[s.type]}" stroke-width="${s.type === 'quay' ? 5 : 3}"/>`, `<text x="${X(mx)}" y="${Z(mz) + 4}" text-anchor="middle" fill="${colour[s.type]}">${s.id}</text>`)
  })
  // Cross-sections from 10 m out to 10 m in; vertical scale exaggerated.
  types.forEach((t, k) => {
    const poly = section(site, t), left = P + k * (pw + 20), D = d => round(left + (d + 10) / 20 * pw, 1), Y = y => round(top + 34 + (w + 2 - Math.max(w - 4, Math.min(w + 2, y))) / 6 * (ph - 44), 1)
    const pts = [[-10, groundAt(poly, -10)], ...poly.filter(q => q[0] > -10 && q[0] < 10), [10, groundAt(poly, 10)]], sheet = Math.max(-10, Math.min(10, site.sheetOverlap))
    const r = report.segments.find(x => x.type === t)
    parts.push(`<text x="${left}" y="${top + 12}" font-weight="600">${t} section</text>`, `<text x="${left}" y="${top + 27}" fill="#555">band ${r.flicker.atRequired} m at ${report.camera.requiredView} m · flicker-free to ${r.flicker.flickerFreeTo} m</text>`)
    parts.push(`<rect x="${D(-10)}" y="${Y(w)}" width="${round(D(sheet) - D(-10), 1)}" height="${round(Y(w - 4) - Y(w), 1)}" fill="${water}"/>`)
    parts.push(`<polygon points="${pts.map(q => `${D(q[0])},${Y(q[1])}`).join(' ')} ${D(10)},${Y(w - 4)} ${D(-10)},${Y(w - 4)}" fill="#e2d3b4" stroke="#8a6d3b" stroke-width="2"/>`)
    parts.push(`<line x1="${D(-10)}" y1="${Y(w)}" x2="${D(sheet)}" y2="${Y(w)}" stroke="#2563eb" stroke-width="3"/>`, `<line x1="${D(0)}" y1="${top + 34}" x2="${D(0)}" y2="${Y(w - 4)}" stroke="#999" stroke-dasharray="2 3"/>`)
    if (site.setback <= 10) parts.push(`<line x1="${D(site.setback)}" y1="${top + 34}" x2="${D(site.setback)}" y2="${Y(w - 4)}" stroke="#c0735a" stroke-dasharray="5 3"/>`)
  })
  parts.push(`<text x="${P}" y="${round(H - 16, 1)}" fill="#555">Blue: water sheet to ${site.sheetOverlap} m past the shoreline (grey dots) · brown: ground and bed · ${report.errors.length ? 'FAIL: ' + report.errors.length + ' finding(s)' : 'PASS'} · flicker-free to ${report.camera.flickerFreeTo} m · synthetic fixture only</text></svg>`)
  return parts.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), json = args.includes('--json'), at = args.indexOf('--svg')
    if (at >= 0 && (!args[at + 1] || args[at + 1].startsWith('--'))) throw new Error('--svg needs an output path')
    const file = args.find((a, i) => !a.startsWith('--') && (at < 0 || i !== at + 1)) ?? resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/shore.json')
    const site = JSON.parse(readFileSync(file, 'utf8')), report = analyse(site)
    if (at >= 0) writeFileSync(args[at + 1], svg(site, report))
    if (json) console.log(JSON.stringify(report, null, 2))
    else if (report.errors.length) { console.log('FAIL synthetic shoreline'); for (const e of report.errors) console.log('- ' + e) }
    else console.log(summary(site, report))
    if (report.errors.length) process.exitCode = 1
  } catch (e) {
    console.error('ERROR ' + e.message)
    process.exitCode = 2
  }
}
