// Offline 15-section road-network, lane-handoff and waterfront validator (issue #1).
// Synthetic topology only. Terrain queries are read-only.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report, round } from './grok-diag.mjs'
import { openTerrain } from './grok-infrastructure-spec.mjs'

const IDS = Array.from({ length: 15 }, (_, i) => 'section-' + String(i + 1).padStart(2, '0'))

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[2] - b[2])
}

function closestOnSegment(p, a, b) {
  const vx = b[0] - a[0], vz = b[2] - a[2]
  const len2 = vx * vx + vz * vz
  const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[2] - a[2]) * vz) / len2))
  return [a[0] + vx * t, a[1] + (b[1] - a[1]) * t, a[2] + vz * t]
}

function segmentGap(a0, a1, b0, b1) {
  const samples = [a0, a1, b0, b1]
  let best = Infinity, at = a0
  for (const p of [a0, a1]) {
    const q = closestOnSegment(p, b0, b1)
    const d = dist(p, q)
    if (d < best) { best = d; at = p }
  }
  for (const p of [b0, b1]) {
    const q = closestOnSegment(p, a0, a1)
    const d = dist(p, q)
    if (d < best) { best = d; at = p }
  }
  return { gap: best, at }
}

function headingDelta(a, b) {
  let d = Math.abs(a - b) % (Math.PI * 2)
  if (d > Math.PI) d = Math.PI * 2 - d
  return d
}

function reachable(ids, links) {
  const adj = Object.fromEntries(ids.map(id => [id, new Set()]))
  for (const [a, b] of links) {
    if (adj[a] && adj[b]) { adj[a].add(b); adj[b].add(a) }
  }
  const seen = new Set()
  const stack = [ids[0]]
  while (stack.length) {
    const id = stack.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const n of adj[id]) stack.push(n)
  }
  return seen
}

function inBox(p, box) {
  return p[0] >= box[0] && p[0] <= box[2] && p[2] >= box[1] && p[2] <= box[3]
}

export function diagnose(data, mode = 'day') {
  const started = performance.now()
  if (data?.version !== 1 || data.unit !== 'm') throw new Error('expected version 1 in meters')
  const findings = []
  let samples = 0
  const limits = data.limits
  const terrain = openTerrain(data.terrain)
  const sections = data.sections ?? []
  const byId = Object.fromEntries(sections.map(s => [s.id, s]))

  if (sections.length !== 15 || IDS.some(id => !byId[id])) {
    findings.push(finding('section_count', 0, 0, 0,
      { count: 15, ids: IDS },
      { count: sections.length, ids: sections.map(s => s.id) },
      'network must contain section-01 through section-15'))
  }

  const vehicleSeen = reachable(IDS.filter(id => byId[id]), data.vehicleLinks ?? [])
  const walkSeen = reachable(IDS.filter(id => byId[id]), data.walkLinks ?? [])
  for (const id of IDS) {
    const s = byId[id]
    if (!s) continue
    samples++
    if (!vehicleSeen.has(id)) {
      findings.push(finding('vehicle_unreachable', s.entry[0], s.entry[1], s.entry[2],
        { reachable: true }, { reachable: false, section: id },
        id + ' is disconnected from the vehicle graph'))
    }
    if (!walkSeen.has(id)) {
      findings.push(finding('walk_unreachable', s.walkEntry[0], s.walkEntry[1], s.walkEntry[2],
        { reachable: true }, { reachable: false, section: id },
        id + ' is disconnected from the pedestrian graph'))
    }
    if (s.turnRadius < limits.minTurnRadius) {
      findings.push(finding('turn_radius', s.entry[0], s.entry[1], s.entry[2],
        { minTurnRadius: limits.minTurnRadius }, { turnRadius: s.turnRadius, section: id },
        id + ' turn radius is too tight for continuous-throttle vehicles'))
    }
    if (s.walkWidth < limits.minWalkWidth) {
      findings.push(finding('walk_width', s.walkEntry[0], s.walkEntry[1], s.walkEntry[2],
        { minWalkWidth: limits.minWalkWidth }, { walkWidth: s.walkWidth },
        id + ' sidewalk is too narrow'))
    }
  }

  for (const [aId, bId] of data.vehicleLinks ?? []) {
    const a = byId[aId], b = byId[bId]
    if (!a || !b) continue
    samples++
    const seam = segmentGap(a.entry, a.exit, b.entry, b.exit)
    if (seam.gap > limits.maxSeamGap) {
      findings.push(finding('lane_seam', seam.at[0], seam.at[1], seam.at[2],
        { maxSeamGap: limits.maxSeamGap }, { gap: round(seam.gap), from: aId, to: bId },
        aId + ' to ' + bId + ' lane handoff gap'))
    }
    if (a.lanes !== b.lanes || Math.abs(a.laneWidth - b.laneWidth) > 1e-9) {
      findings.push(finding('lane_align', seam.at[0], seam.at[1], seam.at[2],
        { lanes: a.lanes, laneWidth: a.laneWidth },
        { lanes: b.lanes, laneWidth: b.laneWidth, from: aId, to: bId },
        aId + ' to ' + bId + ' lane count or width mismatch'))
    }
    const dh = headingDelta(a.heading, b.heading)
    if (dh > limits.maxHeadingDelta && (a.turnRadius < limits.minTurnRadius || b.turnRadius < limits.minTurnRadius)) {
      findings.push(finding('heading_seam', seam.at[0], seam.at[1], seam.at[2],
        { maxHeadingDelta: limits.maxHeadingDelta, minTurnRadius: limits.minTurnRadius },
        { headingDelta: round(dh), turnRadius: [a.turnRadius, b.turnRadius] },
        aId + ' to ' + bId + ' heading discontinuity'))
    }
    const yA = terrain.elevationAt(seam.at[0], seam.at[2])
    const curbStep = Math.abs(a.curbY - b.curbY)
    if (curbStep > limits.maxElevationStep + 1e-9) {
      findings.push(finding('curb_elevation', seam.at[0], yA, seam.at[2],
        { maxElevationStep: limits.maxElevationStep }, { curbStep: round(curbStep) },
        aId + ' to ' + bId + ' curb elevation discontinuity'))
    }
  }

  for (const [aId, bId] of data.walkLinks ?? []) {
    const a = byId[aId], b = byId[bId]
    if (!a || !b) continue
    samples++
    const seam = segmentGap(a.walkEntry, a.walkExit, b.walkEntry, b.walkExit)
    if (seam.gap > 4) {
      findings.push(finding('walk_seam', seam.at[0], seam.at[1], seam.at[2],
        { maxWalkGap: 4 }, { gap: round(seam.gap), from: aId, to: bId },
        aId + ' to ' + bId + ' sidewalk handoff gap'))
    }
    const walkStep = Math.abs(a.walkEntry[1] - b.walkEntry[1])
    if (walkStep > limits.maxElevationStep + 1e-9) {
      findings.push(finding('walk_elevation', seam.at[0], seam.at[1], seam.at[2],
        { maxElevationStep: limits.maxElevationStep }, { walkStep: round(walkStep) },
        aId + ' to ' + bId + ' sidewalk elevation discontinuity'))
    }
  }

  for (const r of data.ramps ?? []) {
    samples++
    if (r.grade > 0.083333 + 1e-6 || r.width < 1.2) {
      findings.push(finding('ramp', r.at[0], r.at[1], r.at[2],
        { maxGrade: 0.083333, minWidth: 1.2 }, { grade: r.grade, width: r.width },
        r.id + ' accessible ramp'))
    }
  }

  const pier = data.pier ?? {}
  if (!(pier.branchX < pier.mainBridgeX)) {
    findings.push(finding('pier_branch_order', pier.branchX ?? 0, 0, 8,
      { branchBeforeBridge: true, mainBridgeX: pier.mainBridgeX },
      { branchX: pier.branchX },
      'long pier must branch before the main bridge'))
  }
  if (pier.buildings !== 2 || pier.boats < 1 || !pier.additionalDock) {
    findings.push(finding('pier_program', pier.branchX ?? 0, 0, 20,
      { buildings: 2, boats: 1, additionalDock: true },
      { buildings: pier.buildings, boats: pier.boats, additionalDock: pier.additionalDock },
      'pier needs two deck buildings, boats and the additional dock'))
  }

  for (const ab of data.abutments ?? []) {
    samples++
    if (ab.clearance < limits.minCollisionClearance) {
      findings.push(finding('abutment_clearance', ab.at[0], ab.at[1], ab.at[2],
        { minCollisionClearance: limits.minCollisionClearance }, { clearance: ab.clearance },
        ab.id + ' collision envelope'))
    }
  }

  const decks = [data.bridge?.deck, pier.deck].filter(Boolean)
  for (const s of sections) {
    for (const p of [s.entry, s.exit, s.walkEntry, s.walkExit]) {
      samples++
      if (data.water && inBox(p, data.water) && !decks.some(d => inBox(p, d))) {
        findings.push(finding('unsafe_water_entry', p[0], terrain.elevationAt(p[0], p[2]), p[2],
          { onDeckOrLand: true }, { inWater: true, section: s.id },
          s.id + ' enters water without a deck'))
      }
    }
  }
  if (data.waterProbe) {
    const p = data.waterProbe
    samples++
    if (inBox(p, data.water) && !decks.some(d => inBox(p, d))) {
      findings.push(finding('unsafe_water_entry', p[0], p[1] ?? 0, p[2],
        { onDeckOrLand: true }, { inWater: true },
        'waterfront probe enters water without a deck'))
    }
  }

  if (mode === 'night' && !(data.promenadeLights?.length >= 1)) {
    findings.push(finding('night_promenade', 22, 0, 8,
      { lights: 1 }, { lights: 0 },
      'night waterfront walking needs promenade lights'))
  }

  const unique = []
  const keys = new Set()
  for (const f of findings) {
    const k = f.code + '|' + f.detail
    if (keys.has(k)) continue
    keys.add(k)
    unique.push(f)
  }

  return report({
    ok: unique.length === 0,
    findings: unique,
    samples,
    started,
    measurements: {
      mode,
      sections: sections.length,
      vehicleReachable: vehicleSeen.size,
      walkReachable: walkSeen.size,
      vehicleLinks: (data.vehicleLinks ?? []).length,
      walkLinks: (data.walkLinks ?? []).length
    }
  })
}

export function diagnoseDayNight(data) {
  const day = diagnose(data, 'day')
  const night = diagnose(data, 'night')
  return { day, night, ok: day.ok && night.ok }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    const json = args.includes('--json')
    const modeArg = args.includes('--night') ? 'night' : args.includes('--day') ? 'day' : 'both'
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-network.json', import.meta.url)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    const run = modeArg === 'both' ? diagnoseDayNight(data) : (() => {
      const one = diagnose(data, modeArg)
      return { [modeArg]: one, ok: one.ok }
    })()
    if (json) console.log(JSON.stringify(run, null, 2))
    else if (modeArg === 'both') {
      const text = formatReport('PASS synthetic 15-section network day', 'FAIL synthetic 15-section network day', run.day)
        + '\n' + formatReport('PASS synthetic 15-section network night', 'FAIL synthetic 15-section network night', run.night)
      if (run.ok) console.log(text)
      else console.error(text)
    } else {
      const one = run[modeArg]
      const text = formatReport('PASS synthetic 15-section network ' + modeArg, 'FAIL synthetic 15-section network ' + modeArg, one)
      if (one.ok) console.log(text)
      else console.error(text)
    }
    if (!run.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
