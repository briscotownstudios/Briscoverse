// Offline pedestrian-route diagnostic for the synthetic crossing (issue #1).
// Samples one connected walk across both road approaches and the bridge.
// Static geometry only: this module does not move agents, render frames,
// or speak for the live game or real-world bridge safety.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const DEFAULT_STEP = 0.25
const DEFAULT_FOUNDER_GRADE = 1 / 12
const DEFAULT_WATER_LEVEL = -0.5
const SCOPE = 'synthetic fixture results only; not real playable game verification'

const pair = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite)
const box = a => Array.isArray(a) && a.length === 4 && a.every(Number.isFinite)
  && a[0] < a[2] && a[1] < a[3]
const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d
const pct = g => round(g * 100, 2)
const over = (value, limit) => Math.abs(value) > limit + 1e-6

export function environment() {
  return { node: process.version, platform: process.platform, arch: process.arch }
}

export function elevation(sections, x) {
  for (const s of sections) {
    const [x0, , x1] = s.road
    if (x >= x0 && x <= x1) {
      const t = (x - x0) / (x1 - x0)
      return s.elevation[0] + (s.elevation[1] - s.elevation[0]) * t
    }
  }
  return null
}

function elevationOrNearest(sections, x) {
  const y = elevation(sections, x)
  if (y !== null) return y
  let best = null, bestDx = Infinity
  for (const s of sections) {
    for (const [ex, ey] of [[s.road[0], s.elevation[0]], [s.road[2], s.elevation[1]]]) {
      const dx = Math.abs(ex - x)
      if (dx < bestDx) { bestDx = dx; best = ey }
    }
  }
  return best
}

function finding(code, x, y, z, expected, actual, detail) {
  return {
    code,
    at: { x: round(x), y: y === null ? null : round(y), z: round(z) },
    expected,
    actual,
    detail
  }
}

function envelope(x, z, r) {
  return [x - r, z - r, x + r, z + r]
}

function walkAt(sections, x) {
  return sections.find(s => x >= s.walk[0] && x <= s.walk[2]) ?? null
}

function distPointBox(x, z, b) {
  const dx = x < b[0] ? b[0] - x : x > b[2] ? x - b[2] : 0
  const dz = z < b[1] ? b[1] - z : z > b[3] ? z - b[3] : 0
  return Math.hypot(dx, dz)
}

function approachOf(sections, x) {
  if (x >= sections[0].walk[0] && x <= sections[0].walk[2]) return 'left'
  if (x >= sections[2].walk[0] && x <= sections[2].walk[2]) return 'right'
  if (x >= sections[1].walk[0] && x <= sections[1].walk[2]) return 'span'
  return null
}

function clearanceOf(f) {
  return f.actual.envelopeClearance ?? f.actual.colliderClearance ?? Infinity
}

function collapse(findings) {
  const groups = new Map()
  for (const f of findings) {
    const key = f.code + '|' + f.detail
    const prev = groups.get(key)
    if (!prev) { groups.set(key, f); continue }
    if (f.code === 'collision_clearance' && clearanceOf(f) < clearanceOf(prev)) groups.set(key, f)
    if (f.code === 'founder_grade' && Math.abs(f.actual.grade ?? 0) > Math.abs(prev.actual.grade ?? 0)) {
      groups.set(key, f)
    }
  }
  return [...groups.values()]
}

// Accept a grok-route fixture or the shared synthetic crossing contract.
export function normalize(data) {
  if (data?.version !== 1 || data.unit !== 'm') throw new Error('expected version 1 in meters')
  const { water, deck, sections, routes } = data
  if (!box(water) || !box(deck)) throw new Error('invalid site rectangles')
  if (!Array.isArray(sections) || sections.length !== 3
      || !sections.every((s, i) => s?.id === ['left', 'span', 'right'][i]
        && box(s.road) && box(s.walk) && pair(s.elevation))) {
    throw new Error('invalid crossing sections')
  }
  const ped = routes?.pedestrian
  if (!Number.isFinite(ped?.z) || !Number.isFinite(ped?.radius) || ped.radius <= 0) {
    throw new Error('invalid pedestrian route envelope')
  }
  const blockers = data.blockers ?? []
  const colliders = data.colliders ?? data.props ?? []
  if (!Array.isArray(blockers) || !blockers.every(box)) throw new Error('invalid blockers')
  if (!Array.isArray(colliders) || !colliders.every(box)) throw new Error('invalid colliders')
  const sampleStep = data.sampleStep ?? DEFAULT_STEP
  if (!Number.isFinite(sampleStep) || sampleStep <= 0) throw new Error('invalid sampleStep')
  const founder = {
    crestX: data.founder?.crestX ?? 0,
    maxGrade: data.founder?.maxGrade ?? DEFAULT_FOUNDER_GRADE
  }
  if (!Number.isFinite(founder.crestX) || !Number.isFinite(founder.maxGrade) || founder.maxGrade <= 0) {
    throw new Error('invalid founder ascent limits')
  }
  const limits = {
    maxGap: data.limits?.maxGap ?? 0,
    minEnvelopeClearance: data.limits?.minEnvelopeClearance ?? 0,
    maxPedestrianGrade: data.limits?.maxPedestrianGrade ?? data.founder?.maxGrade ?? DEFAULT_FOUNDER_GRADE
  }
  return {
    kind: data.kind ?? 'synthetic',
    water, deck, sections, routes, blockers, colliders, sampleStep, founder, limits,
    waterLevel: Number.isFinite(data.waterLevel) ? data.waterLevel : DEFAULT_WATER_LEVEL,
    pedestrian: ped
  }
}

function sampleXs(x0, x1, step) {
  const n = Math.max(1, Math.round((x1 - x0) / step))
  const xs = []
  for (let i = 0; i <= n; i++) xs.push(x0 + (x1 - x0) * i / n)
  return xs
}

export function diagnose(raw) {
  const started = performance.now()
  const data = normalize(raw)
  const { sections, water, deck, blockers, colliders, sampleStep, founder, limits, pedestrian } = data
  const { z, radius } = pedestrian
  const findings = []
  const x0 = Math.min(...sections.map(s => s.walk[0]))
  const x1 = Math.max(...sections.map(s => s.walk[2]))
  const xs = sampleXs(x0, x1, sampleStep)

  // Sidewalk and elevation seams, independent of sampling.
  for (let i = 1; i < sections.length; i++) {
    const prev = sections[i - 1], cur = sections[i]
    const seamX = cur.walk[0]
    const y = elevationOrNearest(sections, seamX)
    const gap = cur.walk[0] - prev.walk[2]
    if (gap > limits.maxGap + 1e-9) {
      findings.push(finding('route_gap', (prev.walk[2] + cur.walk[0]) / 2, y, z,
        { maxGap: limits.maxGap, walkEnd: prev.walk[2] },
        { gap: round(gap), walkStart: cur.walk[0] },
        prev.id + ' to ' + cur.id + ' walk gap'))
    }
    if (prev.walk[1] !== cur.walk[1] || prev.walk[3] !== cur.walk[3]) {
      findings.push(finding('sidewalk_discontinuity', seamX, y, z,
        { walkZ: [prev.walk[1], prev.walk[3]] },
        { walkZ: [cur.walk[1], cur.walk[3]] },
        cur.id + ' sidewalk does not continue the previous walk edges'))
    }
    if (prev.elevation[1] !== cur.elevation[0]) {
      findings.push(finding('sidewalk_discontinuity', seamX, cur.elevation[0], z,
        { elevation: prev.elevation[1] },
        { elevation: cur.elevation[0] },
        cur.id + ' elevation discontinuity'))
    }
  }
  for (const s of sections) {
    if (s.road[3] !== s.walk[1] || s.road[0] !== s.walk[0] || s.road[2] !== s.walk[2]) {
      findings.push(finding('sidewalk_discontinuity', (s.walk[0] + s.walk[2]) / 2, s.elevation[0], z,
        { roadMeet: [s.road[0], s.road[3], s.road[2]] },
        { walkMeet: [s.walk[0], s.walk[1], s.walk[2]] },
        s.id + ' road and sidewalk do not meet'))
    }
  }

  const approachClearance = {
    left: { min: Infinity, at: null },
    right: { min: Infinity, at: null }
  }
  let steepest = { grade: 0, at: x0, y: elevation(sections, x0) }
  let prevSample = null

  for (const x of xs) {
    const y = elevationOrNearest(sections, x)
    const walk = walkAt(sections, x)
    const env = envelope(x, z, radius)
    const side = approachOf(sections, x)

    if (!walk) {
      findings.push(finding('route_gap', x, y, z,
        { walkCoverage: true },
        { walkCoverage: false },
        'no sidewalk covers the pedestrian sample'))
    } else {
      const lateral = Math.min(z - walk.walk[1], walk.walk[3] - z)
      const envelopeClearance = lateral - radius
      if (side === 'left' || side === 'right') {
        if (envelopeClearance < approachClearance[side].min) {
          approachClearance[side] = { min: envelopeClearance, at: { x, y, z } }
        }
      }
      if (envelopeClearance < limits.minEnvelopeClearance - 1e-9 && (side === 'left' || side === 'right')) {
        findings.push(finding('collision_clearance', x, y, z,
          { minEnvelopeClearance: limits.minEnvelopeClearance, radius },
          { envelopeClearance: round(envelopeClearance), lateral: round(lateral), walkZ: [walk.walk[1], walk.walk[3]] },
          side + ' approach sidewalk clearance'))
      }
    }

    if (overlap(env, water) && !inside(env, deck)) {
      findings.push(finding('unsafe_water_entry', x, y, z,
        { envelopeInsideDeck: true, deck },
        { envelope: env.map(v => round(v)), waterOverlap: true },
        'pedestrian envelope leaves the deck over water'))
    }

    for (const [i, b] of blockers.entries()) {
      if (overlap(env, b) && (side === 'left' || side === 'right')) {
        findings.push(finding('blocked_approach', x, y, z,
          { overlap: false },
          { overlap: true, blocker: i, box: b },
          side + ' approach blocked'))
      }
    }

    for (const [i, c] of colliders.entries()) {
      const dist = distPointBox(x, z, c)
      const clear = dist - radius
      if (side === 'left' || side === 'right') {
        if (clear < approachClearance[side].min) {
          approachClearance[side] = { min: clear, at: { x, y, z } }
        }
        if (clear < limits.minEnvelopeClearance - 1e-9) {
          findings.push(finding('collision_clearance', x, y, z,
            { minEnvelopeClearance: limits.minEnvelopeClearance, radius },
            { colliderClearance: round(clear), collider: i, distance: round(dist) },
            side + ' approach collider clearance'))
        }
      }
    }

    const sampledY = elevation(sections, x)
    if (prevSample && sampledY !== null && prevSample.y !== null) {
      const grade = (sampledY - prevSample.y) / (x - prevSample.x)
      if (Math.abs(grade) > Math.abs(steepest.grade) + 1e-12) steepest = { grade, at: x, y: sampledY }
      if (over(grade, limits.maxPedestrianGrade)) {
        findings.push(finding('founder_grade', x, sampledY, z,
          { maxPedestrianGrade: limits.maxPedestrianGrade },
          { grade: round(grade, 5), fromX: round(prevSample.x) },
          'sampled pedestrian grade exceeds the limit'))
      }
    }
    prevSample = { x, y: sampledY }
  }

  // Collision clearance must be measured on both approaches, even when one already failed.
  for (const side of ['left', 'right']) {
    const rec = approachClearance[side]
    if (rec.min === Infinity) {
      const s = sections[side === 'left' ? 0 : 2]
      const x = (s.walk[0] + s.walk[2]) / 2
      findings.push(finding('collision_clearance', x, elevationOrNearest(sections, x), z,
        { sampled: true },
        { sampled: false },
        side + ' approach was not sampled for clearance'))
    }
  }

  // Fictional Founder ascent: each approach start up to the crest, plus section grade.
  const crestY = elevation(sections, founder.crestX)
  const ascents = []
  for (const [side, startX] of [['left', sections[0].walk[0]], ['right', sections[2].walk[2]]]) {
    const startY = elevation(sections, startX)
    const run = Math.abs(founder.crestX - startX)
    const rise = crestY === null || startY === null ? null : crestY - startY
    const grade = rise === null || run === 0 ? null : rise / run
    ascents.push({ side, startX, startY, crestX: founder.crestX, crestY, run, rise, grade })
    if (grade !== null && over(grade, founder.maxGrade)) {
      findings.push(finding('founder_grade', startX, startY, z,
        { maxGrade: founder.maxGrade, crestX: founder.crestX, crestY },
        { grade: round(grade, 5), rise: round(rise), run: round(run) },
        'fictional Founder ascent on the ' + side + ' approach'))
    }
    const section = sections[side === 'left' ? 0 : 2]
    const sectionRun = section.walk[2] - section.walk[0]
    const sectionGrade = (section.elevation[1] - section.elevation[0]) / sectionRun
    if (over(sectionGrade, founder.maxGrade)) {
      findings.push(finding('founder_grade', section.walk[0], section.elevation[0], z,
        { maxGrade: founder.maxGrade },
        { grade: round(sectionGrade, 5), rise: round(section.elevation[1] - section.elevation[0]), run: round(sectionRun) },
        side + ' approach grade'))
    }
  }

  const unique = collapse(findings)
  const runtimeMs = round(performance.now() - started, 3)
  return {
    ok: unique.length === 0,
    findings: unique,
    samples: xs.length,
    runtimeMs,
    environment: environment(),
    scope: SCOPE,
    kind: data.kind,
    measurements: {
      route: { from: [round(x0), z], to: [round(x1), z], radius },
      sampleStep,
      leftApproachClearance: approachClearance.left.min === Infinity ? null : round(approachClearance.left.min),
      rightApproachClearance: approachClearance.right.min === Infinity ? null : round(approachClearance.right.min),
      steepestSampleGrade: round(steepest.grade, 5),
      founderAscents: ascents.map(a => ({
        side: a.side,
        start: [a.startX, z, a.startY === null ? null : round(a.startY)],
        crest: [a.crestX, z, a.crestY === null ? null : round(a.crestY)],
        grade: a.grade === null ? null : round(a.grade, 5),
        gradePct: a.grade === null ? null : pct(a.grade)
      }))
    }
  }
}

export function formatReport(report) {
  const lines = []
  if (report.ok) lines.push('PASS synthetic pedestrian route diagnostic')
  else {
    lines.push('FAIL synthetic pedestrian route diagnostic')
    for (const f of report.findings) {
      lines.push(
        f.code
        + ' at x=' + f.at.x + ' y=' + f.at.y + ' z=' + f.at.z
        + ' expected ' + JSON.stringify(f.expected)
        + ' actual ' + JSON.stringify(f.actual)
        + ' (' + f.detail + ')'
      )
    }
  }
  lines.push('samples: ' + report.samples)
  lines.push('runtime_ms: ' + report.runtimeMs)
  lines.push('environment: Node ' + report.environment.node + ' ' + report.environment.platform + ' ' + report.environment.arch)
  if (report.measurements) {
    lines.push('left approach min clearance: ' + report.measurements.leftApproachClearance + ' m')
    lines.push('right approach min clearance: ' + report.measurements.rightApproachClearance + ' m')
    for (const a of report.measurements.founderAscents) {
      lines.push('founder ascent ' + a.side + ': ' + a.gradePct + '% over ' + round(Math.abs(a.crest[0] - a.start[0])) + ' m')
    }
  }
  lines.push('scope: ' + report.scope)
  return lines.join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    const json = args.includes('--json')
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-route.json', import.meta.url)
    const report = diagnose(JSON.parse(readFileSync(path, 'utf8')))
    if (json) console.log(JSON.stringify(report, null, 2))
    else if (report.ok) console.log(formatReport(report))
    else console.error(formatReport(report))
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
