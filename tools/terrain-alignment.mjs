// Approach alignment checks for a hillside road (issue #2). Integration's
// direction: keep approved crests and lengthen approaches instead. This
// checks a road that climbs a synthetic hill to a preserved crest. It covers
// grade along the road, horizontal curve radius, cut and fill at the centre
// and both edges (where the hill's cross-slope shows up), the corridor and
// keep-out areas, tie-ins, vertical-curve rate and travel both ways. design() finds bends that
// meet a target grade.
// Static geometry only: no vehicles are simulated and nothing here speaks
// for the live game or for real-world engineering safety.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const SAMPLE = 0.25 // metres between samples along the road
const DENSE = 8000 // parameter steps used to measure a curve's length
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d
const pct = g => round(g * 100, 2) + '%'

// Natural ground: level below the foot, a constant slope up to the crest
// line, then the preserved crest platform at full rise.
export function ground(hill, z) {
  if (z <= hill.foot) return 0
  if (z >= hill.crest) return hill.rise
  return hill.rise * (z - hill.foot) / (hill.crest - hill.foot)
}

// Road elevation along the road: level tie-in, parabolic toe, constant
// pitch, parabolic cap, level tie-in. Preserves both end elevations exactly.
export function profile(s, length, y0, y1, toe, cap) {
  const rise = y1 - y0
  if (s <= 0) return y0
  if (s >= length) return y1
  const pitch = rise / (length - (toe + cap) / 2)
  if (s < toe) return y0 + pitch * s * s / (2 * toe)
  if (s > length - cap) return y1 - pitch * (length - s) ** 2 / (2 * cap)
  return y0 + pitch * (s - toe / 2)
}

// Shortest road that carries `rise` with toe and cap curves at `grade`.
export const requiredLength = (rise, grade, toe, cap) => Math.abs(rise) / grade + (toe + cap) / 2

// Centreline as a function of t in [0, 1]. A bend swings off the chord
// by swing·sin(bends·π·t): one bend is a single sweeping curve, two make
// an S. Positive swing is to the left of the direction of travel.
function centreline(road) {
  const [x0, z0] = road.from, [x1, z1] = road.to, a = road.alignment ?? { type: 'straight' }
  const dx = x1 - x0, dz = z1 - z0, chord = Math.hypot(dx, dz), nx = -dz / chord, nz = dx / chord
  if (a.type === 'straight') return t => [x0 + dx * t, z0 + dz * t]
  if (a.type === 'bend') return t => {
    const o = a.swing * Math.sin(a.bends * Math.PI * t)
    return [x0 + dx * t + nx * o, z0 + dz * t + nz * o]
  }
  if (a.type === 'points') {
    const p = a.points, seg = p.slice(1).map((q, i) => Math.hypot(q[0] - p[i][0], q[1] - p[i][1])), total = seg.reduce((u, v) => u + v, 0)
    return t => {
      let d = t * total
      for (let i = 0; i < seg.length; i++) {
        if (d <= seg[i] || i === seg.length - 1) { const f = seg[i] ? Math.min(1, d / seg[i]) : 0; return [p[i][0] + (p[i + 1][0] - p[i][0]) * f, p[i][1] + (p[i + 1][1] - p[i][1]) * f] }
        d -= seg[i]
      }
    }
  }
  throw new Error(`unknown alignment type ${a.type}`)
}

// Resample the centreline every SAMPLE metres of road length.
export function stations(road) {
  const f = centreline(road), dense = [f(0)], cum = [0]
  for (let i = 1; i <= DENSE; i++) {
    const p = f(i / DENSE), q = dense[i - 1]
    dense.push(p); cum.push(cum[i - 1] + Math.hypot(p[0] - q[0], p[1] - q[1]))
  }
  const length = cum[DENSE], n = Math.max(2, Math.round(length / SAMPLE)), out = []
  let j = 0
  for (let i = 0; i <= n; i++) {
    const s = length * i / n
    while (j < DENSE - 1 && cum[j + 1] < s) j++
    const f2 = cum[j + 1] > cum[j] ? (s - cum[j]) / (cum[j + 1] - cum[j]) : 0
    out.push({ s, x: dense[j][0] + (dense[j + 1][0] - dense[j][0]) * f2, z: dense[j][1] + (dense[j + 1][1] - dense[j][1]) * f2 })
  }
  // Unit tangent and left normal from neighbouring stations.
  for (let i = 0; i < out.length; i++) {
    const a = out[Math.max(0, i - 1)], b = out[Math.min(out.length - 1, i + 1)], d = Math.hypot(b.x - a.x, b.z - a.z) || 1
    out[i].tx = (b.x - a.x) / d; out[i].tz = (b.z - a.z) / d
  }
  return { length, points: out }
}

// Circumradius through stations `span` metres either side.
function radiusAt(points, i, span = 2) {
  const k = Math.round(span / SAMPLE), a = points[i - k], b = points[i], c = points[i + k]
  if (!a || !c) return Infinity
  const ab = Math.hypot(b.x - a.x, b.z - a.z), bc = Math.hypot(c.x - b.x, c.z - b.z), ca = Math.hypot(a.x - c.x, a.z - c.z)
  const area = Math.abs((b.x - a.x) * (c.z - a.z) - (c.x - a.x) * (b.z - a.z)) / 2
  return area < 1e-9 ? Infinity : ab * bc * ca / (4 * area)
}

const insideBox = ([x0, z0, x1, z1], x, z) => x > x0 && x < x1 && z > z0 && z < z1

// Reject files missing what the checks need, rather than passing them.
export function validate(site) {
  const need = { hill: ['foot', 'crest', 'rise'], road: ['from', 'to', 'halfWidth', 'toe', 'cap'], limits: ['vehicleGrade', 'pedestrianGrade', 'tieInGrade', 'gradeChange', 'minRadius', 'maxCutFill', 'step'] }
  const missing = []
  for (const [k, fields] of Object.entries(need)) for (const f of fields) if (site?.[k]?.[f] === undefined) missing.push(`${k}.${f}`)
  if (!Array.isArray(site?.corridor) || site.corridor.length !== 2) missing.push('corridor')
  if (missing.length) throw new Error(`alignment file is missing ${missing.join(', ')}`)
  if (!(site.hill.crest > site.hill.foot)) throw new Error('hill.crest must lie beyond hill.foot')
}

export function analyse(site) {
  validate(site)
  const { hill, road, limits: L } = site, errors = []
  const { length, points } = stations(road)
  const y0 = ground(hill, road.from[1]), y1 = hill.rise
  const required = requiredLength(y1 - y0, Math.min(L.vehicleGrade, L.pedestrianGrade), road.toe, road.cap)
  const grade = Math.min(L.vehicleGrade, L.pedestrianGrade)
  let steepest = { grade: 0, at: 0 }, tight = { radius: Infinity, at: 0 }, cut = { depth: 0, at: 0, edge: 'centre' }, fill = { depth: 0, at: 0, edge: 'centre' }
  const outside = [], blocked = new Map()
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    p.y = profile(p.s, length, y0, y1, road.toe, road.cap)
    if (i) {
      const g = (p.y - points[i - 1].y) / (p.s - points[i - 1].s)
      if (Math.abs(g) > Math.abs(steepest.grade) + 1e-12) steepest = { grade: g, at: round(points[i - 1].s, 2) }
    }
    const r = radiusAt(points, i)
    if (r < tight.radius) tight = { radius: r, at: round(p.s, 2) }
    // The deck is level across (fixed camber), so the hill's cross-slope
    // appears as extra cut on the uphill edge and fill on the downhill edge.
    for (const [edge, o] of [['left', road.halfWidth], ['centre', 0], ['right', -road.halfWidth]]) {
      const x = p.x - p.tz * o, z = p.z + p.tx * o, d = p.y - ground(hill, z)
      if (-d > cut.depth) cut = { depth: -d, at: round(p.s, 2), edge }
      if (d > fill.depth) fill = { depth: d, at: round(p.s, 2), edge }
      if (o && (x < site.corridor[0] || x > site.corridor[1])) outside.push(round(p.s, 1))
      // The crest court is where the road arrives, so the last cap length is allowed inside it.
      for (const k of site.keepOut ?? []) if (insideBox(k.box, x, z) && !(k.box[1] >= hill.crest && p.s >= length - road.cap)) {
        if (!blocked.has(k.name)) blocked.set(k.name, round(p.s, 1))
      }
    }
  }
  // Tie-ins: both ends meet their datum exactly and join it level.
  const end = points.at(-1), gradeAt = i => (points[i].y - points[i - 1].y) / (points[i].s - points[i - 1].s)
  const startGrade = Math.abs(gradeAt(1)), endGrade = Math.abs(gradeAt(points.length - 1))
  if (Math.abs(points[0].y - y0) > 1e-9) errors.push(`start tie-in at ${round(points[0].y)} m, ground is ${round(y0)} m`)
  if (Math.abs(end.y - y1) > 1e-9) errors.push(`crest tie-in at ${round(end.y)} m; the approved crest is ${round(y1)} m and must not change`)
  for (const [name, g] of [['start', startGrade], ['crest', endGrade]]) if (g > L.tieInGrade + 1e-9) errors.push(`${name} tie-in grade ${pct(g)} at the joint exceeds ${pct(L.tieInGrade)}`)
  // Vertical curves: how fast the grade changes, per metre of road.
  const k = Math.round(1 / SAMPLE)
  let bend = { rate: 0, at: 0 }
  for (let i = k + 1; i < points.length; i++) {
    const rate = Math.abs(gradeAt(i) - gradeAt(i - k)) / (points[i].s - points[i - k].s)
    if (rate > bend.rate + 1e-12) bend = { rate, at: round(points[i].s, 2) }
  }
  if (bend.rate > L.gradeChange + 1e-9) errors.push(`grade changes ${pct(bend.rate)} per metre at s=${bend.at} m, over ${pct(L.gradeChange)}: lengthen the toe or cap curve`)
  if (Math.abs(steepest.grade) > grade + 1e-9) errors.push(`grade ${pct(steepest.grade)} at s=${steepest.at} m exceeds ${pct(grade)}: lengthen the road from ${round(length, 1)} m to at least ${round(required, 1)} m (+${round(required - length, 1)} m), keeping the crest`)
  if (tight.radius < L.minRadius - 1e-9) errors.push(`curve radius ${round(tight.radius, 1)} m at s=${tight.at} m is under ${L.minRadius} m`)
  if (cut.depth > L.maxCutFill + 1e-9) errors.push(`cut ${round(cut.depth, 2)} m at the ${cut.edge} (s=${cut.at} m) exceeds ${L.maxCutFill} m: retaining wall or wider bench needed`)
  if (fill.depth > L.maxCutFill + 1e-9) errors.push(`fill ${round(fill.depth, 2)} m at the ${fill.edge} (s=${fill.at} m) exceeds ${L.maxCutFill} m: retaining wall or wider bench needed`)
  if (outside.length) errors.push(`road edge leaves the corridor [${site.corridor.join(', ')}] from s=${outside[0]} m`)
  for (const [name, s] of blocked) errors.push(`road crosses keep-out "${name}" at s=${s} m`)
  // Travel both ways: the same samples, read in each direction.
  const trips = ['up', 'down'].map(direction => {
    const seq = direction === 'up' ? points : [...points].reverse(), out = []
    let climb = 0, descent = 0
    for (let i = 1; i < seq.length; i++) {
      const dy = seq[i].y - seq[i - 1].y, ds = Math.abs(seq[i].s - seq[i - 1].s)
      if (Math.abs(dy) > L.step + Math.abs(steepest.grade) * ds + 1e-9) out.push(`${direction}: elevation step ${round(dy)} m at s=${round(seq[i].s, 2)}`)
      if (dy > 0) climb += dy; else descent -= dy
    }
    errors.push(...out)
    return { direction, climb: round(climb), descent: round(descent), samples: seq.length }
  })
  return {
    alignment: road.alignment ?? { type: 'straight' }, length: round(length, 2), required: round(required, 2),
    steepest: { grade: pct(steepest.grade), at: steepest.at }, minRadius: { radius: Number.isFinite(tight.radius) ? round(tight.radius, 1) : null, at: tight.at },
    cut: { ...cut, depth: round(cut.depth, 2) }, fill: { ...fill, depth: round(fill.depth, 2) },
    crest: { approved: y1, road: round(end.y, 6) }, tieIns: { start: pct(startGrade), crest: pct(endGrade) }, gradeChange: { perMetre: pct(bend.rate), at: bend.at },
    trips, errors, points
  }
}

// Bends that carry the rise at `grade` along a road of the same ends.
// Swing is solved by bisection on road length; both directions are tried.
export function design(site, grade = Math.min(site.limits.vehicleGrade, site.limits.pedestrianGrade), maxBends = 3) {
  const { hill, road } = site, need = requiredLength(hill.rise - ground(hill, road.from[1]), grade, road.toe, road.cap), out = []
  for (let bends = 1; bends <= maxBends; bends++) for (const side of [1, -1]) {
    let lo = 0, hi = 400
    for (let k = 0; k < 50; k++) {
      const mid = (lo + hi) / 2
      stations({ ...road, alignment: { type: 'bend', bends, swing: mid } }).length < need ? lo = mid : hi = mid
    }
    const swing = Math.ceil(hi * 10) / 10 * side
    // Checked against the target grade in place of the site's grade limits; every other limit applies.
    const trial = { ...site, limits: { ...site.limits, vehicleGrade: grade, pedestrianGrade: grade }, road: { ...road, alignment: { type: 'bend', bends, swing } } }
    const r = analyse(trial)
    out.push({ bends, swing, length: r.length, grade: r.steepest.grade, minRadius: r.minRadius.radius, cut: r.cut.depth, fill: r.fill.depth, passes: !r.errors.length, errors: r.errors })
  }
  return { grade: pct(grade), required: round(need, 2), candidates: out.sort((a, b) => b.passes - a.passes || a.bends - b.bends || b.minRadius - a.minRadius) }
}

// Plan view above the elevation profile, as standalone SVG.
export function svg(site, report) {
  const W = 760, P = 40, pts = report.points, [cx0, cx1] = site.corridor, z0 = Math.min(site.road.from[1], site.hill.foot) - 10, z1 = site.hill.crest + 30
  const sx = (W - 2 * P) / (cx1 - cx0), planH = (z1 - z0) * sx, X = x => P + (x - cx0) * sx, Z = z => P + planH - (z - z0) * sx
  const profTop = P * 2 + planH, profH = 200, maxS = report.length, Ps = s => P + s / maxS * (W - 2 * P), Py = y => profTop + profH - y / site.hill.rise * (profH - 20)
  const line = (a, attrs) => `<polyline fill="none" ${attrs} points="${a.map(p => p.map(v => round(v, 1)).join(',')).join(' ')}"/>`
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${profTop + profH + P}" font-family="system-ui,sans-serif" font-size="12">`, `<rect width="100%" height="100%" fill="#fff"/>`]
  for (let z = site.hill.foot; z <= site.hill.crest; z += (site.hill.crest - site.hill.foot) / site.hill.rise * 2) parts.push(`<line x1="${X(cx0)}" x2="${X(cx1)}" y1="${round(Z(z), 1)}" y2="${round(Z(z), 1)}" stroke="#cfe3c4"/><text x="${X(cx1) + 4}" y="${round(Z(z), 1) + 4}" fill="#6b8f5a">${round(ground(site.hill, z), 1)}</text>`)
  parts.push(`<rect x="${X(cx0)}" y="${Z(z1)}" width="${X(cx1) - X(cx0)}" height="${planH}" fill="none" stroke="#999" stroke-dasharray="4 3"/>`)
  for (const k of site.keepOut ?? []) parts.push(`<rect x="${X(k.box[0])}" y="${Z(k.box[3])}" width="${(k.box[2] - k.box[0]) * sx}" height="${(k.box[3] - k.box[1]) * sx}" fill="#f4d9cf" stroke="#c0735a"/><text x="${X(k.box[0]) + 3}" y="${Z(k.box[3]) + 14}" fill="#8a4b37">${k.name}</text>`)
  for (const o of [site.road.halfWidth, -site.road.halfWidth]) parts.push(line(pts.filter((_, i) => i % 4 === 0).map(p => [X(p.x - p.tz * o), Z(p.z + p.tx * o)]), 'stroke="#555" stroke-width="1"'))
  parts.push(line(pts.filter((_, i) => i % 4 === 0).map(p => [X(p.x), Z(p.z)]), `stroke="${report.errors.length ? '#c0392b' : '#2563eb'}" stroke-width="2"`))
  parts.push(`<text x="${P}" y="${P - 14}" font-weight="600">Plan (1 grid line per 2 m of rise) · ${report.alignment.type}${report.alignment.bends ? ` ×${report.alignment.bends}, swing ${report.alignment.swing} m` : ''}</text>`)
  parts.push(line([[Ps(0), Py(0)], [Ps(maxS), Py(0)]], 'stroke="#bbb"'), line(pts.filter((_, i) => i % 4 === 0).map(p => [Ps(p.s), Py(ground(site.hill, p.z))]), 'stroke="#6b8f5a" stroke-dasharray="5 3" stroke-width="1.5"'))
  parts.push(line(pts.filter((_, i) => i % 4 === 0).map(p => [Ps(p.s), Py(p.y)]), `stroke="${report.errors.length ? '#c0392b' : '#2563eb'}" stroke-width="2"`))
  parts.push(`<text x="${P}" y="${profTop - 8}" font-weight="600">Profile along the road · length ${report.length} m · steepest ${report.steepest.grade} · min radius ${report.minRadius.radius ?? '∞'} m · cut ${report.cut.depth} m / fill ${report.fill.depth} m</text>`)
  parts.push(`<text x="${P}" y="${profTop + profH + 24}" fill="#555">Solid: road · dashed green: natural ground under the centreline · crest held at ${report.crest.approved} m · ${report.errors.length ? report.errors.length + ' finding(s)' : 'PASS'}</text></svg>`)
  return parts.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2), json = args.includes('--json'), at = args.indexOf('--svg'), de = args.indexOf('--design')
    const flagValues = new Set([at, de].filter(i => i >= 0).map(i => i + 1))
    const file = args.find((a, i) => !a.startsWith('--') && !flagValues.has(i)) ?? resolve(dirname(fileURLToPath(import.meta.url)), '../fixtures/alignment.json')
    const site = JSON.parse(readFileSync(file, 'utf8'))
    if (de >= 0) {
      const d = design(site, args[de + 1] && !args[de + 1].startsWith('--') ? Number(args[de + 1]) : undefined)
      if (json) console.log(JSON.stringify(d, null, 2))
      else {
        console.log(`Bends that carry ${site.hill.rise} m at ${d.grade} (road needs ${d.required} m):`)
        for (const c of d.candidates) console.log(`${c.passes ? 'PASS' : 'FAIL'} ${c.bends} bend(s), swing ${c.swing} m: length ${c.length} m, ${c.grade}, min radius ${c.minRadius} m, cut ${c.cut} m, fill ${c.fill} m${c.passes ? '' : ' · ' + c.errors[0]}`)
      }
    } else {
      const report = analyse(site), { points, ...summary } = report
      if (at >= 0) writeFileSync(args[at + 1], svg(site, report))
      if (json) console.log(JSON.stringify(summary, null, 2))
      else if (report.errors.length) { console.log('FAIL synthetic approach alignment'); for (const e of report.errors) console.log('- ' + e) }
      else console.log(`PASS synthetic approach alignment: ${report.length} m road, steepest ${report.steepest.grade}, min radius ${report.minRadius.radius ?? '∞'} m, cut ${report.cut.depth} m, fill ${report.fill.depth} m, crest held at ${report.crest.approved} m, 2 trips`)
      if (report.errors.length) process.exitCode = 1
    }
  } catch (e) {
    console.error('ERROR ' + e.message)
    process.exitCode = 2
  }
}
