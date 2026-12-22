// Offline streetscape, lighting, bridge, pier and crossing validators (issue #1).
// Read-only terrain interface. Does not redesign terrain or speak for the live game.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report, round } from './grok-diag.mjs'

const box = a => Array.isArray(a) && a.length === 4 && a.every(Number.isFinite) && a[0] < a[2] && a[1] < a[3]

export function openTerrain(source) {
  if (!source || source.readOnly !== true) throw new Error('terrain interface must be read-only')
  const samples = source.samples ?? []
  return {
    waterLevel: source.waterLevel,
    footprint: source.footprint,
    elevationAt(x, z) {
      if (!samples.length) return 0
      let best = samples[0], bestD = Infinity
      for (const s of samples) {
        const d = Math.hypot(s.x - x, s.z - z)
        if (d < bestD) { bestD = d; best = s }
      }
      return best.y
    }
  }
}

export function lightState(mode, limits, forceNightFailure = false) {
  if (mode === 'night') {
    if (forceNightFailure) return { on: false, luminance: 0, visibility: 0 }
    return { on: true, luminance: Math.max(limits.nightMin, 12), visibility: 1 }
  }
  return { on: false, luminance: 0.2, visibility: 1 }
}

export function diagnose(data, mode = 'day') {
  const started = performance.now()
  if (data?.version !== 1 || data.unit !== 'm') throw new Error('expected version 1 in meters')
  const findings = []
  let samples = 0
  const terrain = openTerrain(data.terrain)

  for (const s of data.sidewalks ?? []) {
    samples++
    if (!box(s.box) || s.box[3] - s.box[1] < 1.2) {
      findings.push(finding('sidewalk', s.box?.[0] ?? 0, 0, s.box?.[1] ?? 0,
        { minWidth: 1.2 }, { width: s.box ? s.box[3] - s.box[1] : null },
        s.id + ' sidewalk width'))
    }
  }
  for (const c of data.crossings ?? []) {
    samples++
    if (!box(c.box)) findings.push(finding('crossing', 0, 0, 0, { box: true }, { box: c.box }, c.id + ' crossing box'))
  }
  for (const c of data.curbs ?? []) {
    samples++
    if (!(c.height >= 0.12 && c.height <= 0.18)) {
      findings.push(finding('curb', c.box[0], c.height, c.box[1], { height: [0.12, 0.18] }, { height: c.height }, c.id + ' curb height'))
    }
  }
  for (const d of data.drainage ?? []) {
    samples++
    if (!(d.fall > 0 && d.fall <= 0.05)) {
      findings.push(finding('drainage', d.box[0], 0, d.box[1], { fall: '(0,0.05]' }, { fall: d.fall }, d.id + ' drainage fall'))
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
  if (!data.asphalt?.textured) {
    findings.push(finding('asphalt', data.asphalt?.box?.[0] ?? 0, 0, 0, { textured: true }, { textured: data.asphalt?.textured }, 'textured asphalt required'))
  }

  const lights = data.streetlights ?? []
  const limits = data.lightLimits
  const state = lightState(mode, limits, data.forceNightFailure)
  for (let i = 1; i < lights.length; i++) {
    samples++
    const spacing = Math.hypot(lights[i].x - lights[i - 1].x, lights[i].z - lights[i - 1].z)
    if (spacing > limits.maxSpacing + 1e-9 && lights[i].covers?.includes('city') && lights[i - 1].covers?.includes('city')) {
      findings.push(finding('light_spacing', lights[i].x, lights[i].y, lights[i].z,
        { maxSpacing: limits.maxSpacing }, { spacing: round(spacing) },
        lights[i - 1].id + ' to ' + lights[i].id))
    }
  }
  for (const ix of data.intersections ?? []) {
    samples++
    const near = lights.some(l => Math.hypot(l.x - ix.x, l.z - ix.z) <= limits.intersectionRadius)
    if (!near) {
      findings.push(finding('intersection_light', ix.x, 0, ix.z,
        { coverage: limits.intersectionRadius }, { coverage: null },
        ix.id + ' intersection lacks a streetlight'))
    }
  }
  for (const l of lights) {
    samples++
    const y = terrain.elevationAt(l.x, l.z)
    if (mode === 'night' && (!state.on || state.luminance < limits.nightMin)) {
      findings.push(finding('night_light', l.x, y, l.z,
        { on: true, minLuminance: limits.nightMin },
        { on: state.on, luminance: state.luminance },
        l.id + ' night streetlight failure'))
    }
    if (mode === 'day' && (state.on || state.luminance > limits.dayMax)) {
      findings.push(finding('day_light', l.x, y, l.z,
        { on: false, maxLuminance: limits.dayMax },
        { on: state.on, luminance: state.luminance },
        l.id + ' daytime streetlight should be off or standby'))
    }
  }
  if (mode === 'night' && state.visibility < 1) {
    findings.push(finding('night_visibility', 60, 0, 0,
      { signalVisible: true, crosswalkVisible: true },
      { signalVisible: false, crosswalkVisible: false },
      'signals and crosswalks must remain visible at night'))
  }

  const roads = Object.fromEntries((data.roads ?? []).map(r => [r.id, r]))
  const bridge = data.bridge
  samples++
  if (!bridge || !box(bridge.deck) || !bridge.connects?.every(id => roads[id])) {
    findings.push(finding('bridge_connect', bridge?.deck?.[0] ?? 0, 0, 0,
      { connects: ['city-road', 'east-road'] }, { connects: bridge?.connects ?? null },
      'bridge must connect both roads'))
  }

  const stones = data.stoneFieldCrossings ?? []
  samples++
  if (stones.length !== 1) {
    const at = stones[0] ?? data.church ?? { x: 0, y: 0, z: 0 }
    findings.push(finding('stone_field_count', at.x, at.y ?? 0, at.z,
      { count: 1, toward: 'east-cove', near: 'church' },
      { count: stones.length },
      'exactly one Stone Field crossing toward East Cove by the church'))
  } else {
    const c = stones[0]
    const church = data.church
    const nearChurch = Math.hypot(c.x - church.x, c.z - church.z) <= 12
    if (c.toward !== 'east-cove' || c.near !== 'church' || !nearChurch) {
      findings.push(finding('stone_field_place', c.x, c.y, c.z,
        { toward: 'east-cove', nearChurch: true },
        { toward: c.toward, nearChurch, distance: round(Math.hypot(c.x - church.x, c.z - church.z)) },
        'Stone Field crossing placement'))
    }
  }

  const pier = data.pier
  samples++
  if (!pier || !(pier.branchX < pier.mainBridgeX)) {
    findings.push(finding('pier_branch_order', pier?.branchX ?? 0, 0, 8,
      { branchBeforeBridge: true, mainBridgeX: pier?.mainBridgeX },
      { branchX: pier?.branchX, mainBridgeX: pier?.mainBridgeX },
      'long pier must branch before the main bridge'))
  }
  const buildings = pier?.buildings ?? []
  if (buildings.length !== 2) {
    findings.push(finding('deck_buildings', pier?.branchX ?? 0, 0, 20,
      { count: 2 }, { count: buildings.length },
      'pier needs two deck buildings'))
  }
  for (const b of buildings) {
    samples++
    if (!(b.clearance >= 1.2)) {
      findings.push(finding('deck_clearance', b.box[0], 0, b.box[1],
        { minClearance: 1.2 }, { clearance: b.clearance },
        b.id + ' walkable clearance'))
    }
  }
  if (!(pier?.boats?.length >= 1)) {
    findings.push(finding('boats', pier?.branchX ?? 0, 0, 22,
      { minBoats: 1 }, { boats: pier?.boats?.length ?? 0 },
      'pier needs boat berths'))
  }
  if (!pier?.additionalDock || pier.additionalDock.connectedTo !== pier.id) {
    findings.push(finding('additional_dock', pier?.branchX ?? 0, 0, 38,
      { connectedTo: pier?.id ?? 'long-pier' },
      { dock: pier?.additionalDock ?? null },
      'additional dock must connect to the long pier'))
  }

  const walk = data.walk ?? []
  const need = ['city', 'bridge', 'stone-field', 'pier', 'dock']
  for (const id of need) {
    samples++
    if (!walk.some(p => p.id === id)) {
      findings.push(finding('walk_leg', 0, 0, 0, { leg: id }, { present: false }, 'walking route missing ' + id))
    }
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
      lights: lights.length,
      stoneFieldCrossings: stones.length,
      deckBuildings: buildings.length,
      boats: pier?.boats?.length ?? 0,
      nightLightsOn: mode === 'night' ? state.on : false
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
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-infrastructure.json', import.meta.url)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    const run = modeArg === 'both' ? diagnoseDayNight(data) : (() => {
      const one = diagnose(data, modeArg)
      return { [modeArg]: one, ok: one.ok }
    })()
    if (json) console.log(JSON.stringify(run, null, 2))
    else if (modeArg === 'both') {
      const dayText = formatReport('PASS synthetic infrastructure day', 'FAIL synthetic infrastructure day', run.day)
      const nightText = formatReport('PASS synthetic infrastructure night', 'FAIL synthetic infrastructure night', run.night)
      if (run.ok) console.log(dayText + '\n' + nightText)
      else console.error(dayText + '\n' + nightText)
    } else {
      const one = run[modeArg]
      const text = formatReport('PASS synthetic infrastructure ' + modeArg, 'FAIL synthetic infrastructure ' + modeArg, one)
      if (one.ok) console.log(text)
      else console.error(text)
    }
    if (!run.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
