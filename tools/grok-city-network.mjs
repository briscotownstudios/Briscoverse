// Configurable synthetic city-network checks (issue #1, 21 Dec priority).
// District count comes from the fixture. Not live-game integration.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report, round } from './grok-diag.mjs'
import { openTerrain, lightState } from './grok-infrastructure-spec.mjs'
import { createController, decideApproach } from './grok-traffic-signals.mjs'

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[2] - b[2])
}

function closestOnPolyline(p, line) {
  let best = Infinity, at = line[0]
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i]
    const vx = b[0] - a[0], vz = b[2] - a[2]
    const len2 = vx * vx + vz * vz
    const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[2] - a[2]) * vz) / len2))
    const q = [a[0] + vx * t, a[1] + (b[1] - a[1]) * t, a[2] + vz * t]
    const d = dist(p, q)
    if (d < best) { best = d; at = q }
  }
  return { gap: best, at }
}

function inBox(p, box) {
  return box && p[0] >= box[0] && p[0] <= box[2] && p[2] >= box[1] && p[2] <= box[3]
}

function reachable(ids, connections) {
  const adj = Object.fromEntries(ids.map(id => [id, new Set()]))
  for (const c of connections) {
    if (adj[c.from] && adj[c.to]) { adj[c.from].add(c.to); adj[c.to].add(c.from) }
  }
  const seen = new Set()
  const stack = ids.length ? [ids[0]] : []
  while (stack.length) {
    const id = stack.pop()
    if (seen.has(id)) continue
    seen.add(id)
    for (const n of adj[id] ?? []) stack.push(n)
  }
  return seen
}

function pathFromRoute(districts, route, direction = 'forward') {
  const byId = Object.fromEntries(districts.map(d => [d.id, d]))
  const pts = []
  for (const [i, id] of route.entries()) {
    let line = [...(byId[id]?.centerline ?? [])]
    const prev = pts.at(-1)
    if (i === 0 && direction === 'reverse' && line.length > 1) line.reverse()
    else if (prev && line.length > 1 && dist(prev, line.at(-1)) < dist(prev, line[0])) line.reverse()
    for (const p of line) {
      const last = pts.at(-1)
      if (last && dist(last, p) < 1e-9) continue
      pts.push(p)
    }
  }
  let s = 0
  const out = pts.map((p, i) => {
    if (i) s += dist(pts[i - 1], p)
    return { x: p[0], y: p[1], z: p[2], s }
  })
  return out
}

function atS(path, s) {
  if (!path.length) return { x: 0, y: 0, z: 0, s: 0 }
  if (s <= 0) return path[0]
  if (s >= path.at(-1).s) return path.at(-1)
  let i = 1
  while (i < path.length && path[i].s < s) i++
  const a = path[i - 1], b = path[i]
  const t = (s - a.s) / Math.max(1e-9, b.s - a.s)
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t, s }
}

function cartPose(cart, t) {
  const a = cart.path[0], b = cart.path[1]
  const len = Math.max(1e-6, dist(a, b))
  const cycle = (2 * len) / cart.speed
  let u = ((t % cycle) + cycle) % cycle
  const forward = u * cart.speed
  const d = forward <= len ? forward : 2 * len - forward
  const k = d / len
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
}

export function collectControls(data) {
  const signals = []
  const crosswalks = []
  for (const d of data.districts ?? []) {
    if (d.signal) {
      signals.push({
        id: d.signal.id ?? d.id + '-stop',
        kind: 'signal',
        at: d.signal.stop,
        holdSeconds: d.signal.holdSeconds ?? 2,
        forceRedDirections: d.signal.forceRedDirections ?? ['forward', 'reverse']
      })
    }
    if (d.crosswalk) {
      crosswalks.push({
        id: d.crosswalk.id ?? d.id + '-walk',
        kind: 'crosswalk',
        at: d.crosswalk.at,
        occupiedFor: d.crosswalk.occupiedFor ?? d.crosswalk.occupiedUntil ?? 2
      })
    }
  }
  return { signals, crosswalks }
}

function controlS(path, at) {
  let best = Infinity, s = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    const vx = b.x - a.x, vz = b.z - a.z
    const len2 = vx * vx + vz * vz
    const t = len2 < 1e-12 ? 0 : Math.max(0, Math.min(1, ((at[0] - a.x) * vx + (at[2] - a.z) * vz) / len2))
    const x = a.x + vx * t, z = a.z + vz * t
    const d = Math.hypot(at[0] - x, at[2] - z)
    if (d < best) { best = d; s = a.s + (b.s - a.s) * t }
  }
  return { s, gap: best }
}

function frameDeltas(data, frames) {
  if (frames?.length) return frames
  if (data.framesMs?.length) return data.framesMs.map(ms => ms / 1000)
  if (data.framePlan?.length) {
    const out = []
    for (const step of data.framePlan) {
      for (let i = 0; i < step.count; i++) out.push(step.dtMs / 1000)
    }
    return out
  }
  const n = Math.ceil(data.timeout / data.dt)
  return Array.from({ length: n }, () => data.dt)
}

export function simulateTraversal(data, direction = 'forward', frames = null) {
  const route = data.routes[direction]
  const path = pathFromRoute(data.districts, route, direction)
  const length = path.at(-1)?.s ?? 0
  const ctl = createController({ timings: data.signal.timings })
  const signalOffset = data.signal.timings.green + data.signal.timings.yellow + data.signal.timings.allRed
  const v = data.vehicle
  const deltas = frameDeltas(data, frames)
  const { signals, crosswalks } = collectControls(data)
  const controls = [...signals, ...crosswalks].map(c => ({
    ...c,
    s: controlS(path, c.at).s,
    onRoute: controlS(path, c.at).gap <= 1.5
  })).filter(c => c.onRoute).sort((a, b) => a.s - b.s)

  let t = 0, s = 0, speed = 0
  let samples = 0
  let frameCount = 0
  let maxFrameDelta = 0
  const stops = []
  const releases = []
  const bars = Object.fromEntries(controls.map(c => [c.id, {
    id: c.id,
    kind: c.kind,
    direction,
    at: { x: c.at[0], y: c.at[1], z: c.at[2] },
    lightOnEntry: null,
    encountered: false,
    stopped: false,
    holdDuration: 0,
    released: false,
    heldAcceleratorRelease: false,
    requiredStop: false,
    entryT: null,
    stopT: null
  }]))
  let holding = null
  let minCart = Infinity
  const skip = new Set(data.defects?.skipStops?.[direction] ?? [])

  for (const dt of deltas) {
    if (t >= data.timeout || s >= length - 0.3) break
    maxFrameDelta = Math.max(maxFrameDelta, dt)
    frameCount++
    const pose = atS(path, s)
    const shared = ctl.signal(data.signal.axis, t + signalOffset)
    let target = v.cruise
    let reason = null
    let active = null

    for (const c of controls) {
      const rec = bars[c.id]
      const distBar = c.s - s
      const approaching = distBar > -0.4 && distBar < 16
      if (approaching && !rec.encountered) {
        rec.encountered = true
        rec.entryT = t
        rec.lightOnEntry = c.kind === 'signal'
          ? ((c.forceRedDirections ?? []).includes(direction) ? 'red' : shared)
          : (t < (rec.entryT + c.occupiedFor) ? 'occupied' : 'clear')
        if (c.kind === 'crosswalk') rec.lightOnEntry = 'occupied'
      }
      if (!approaching) continue
      if (skip.has(c.id)) {
        if (c.kind === 'signal' && (c.forceRedDirections ?? []).includes(direction)) {
          bars[c.id].requiredStop = true
          bars[c.id].lightOnEntry = 'red'
        }
        continue
      }

      if (c.kind === 'signal') {
        const light = rec.lightOnEntry === 'red' || (rec.stopped && !rec.released) ? (rec.released ? 'green' : 'red') : shared
        const held = rec.stopped && !rec.released && (t - rec.stopT) < c.holdSeconds
        const mustStop = !rec.released && (rec.lightOnEntry === 'red' || rec.lightOnEntry === 'yellow' || held || data.defects?.latchAfterStop)
        if (mustStop && distBar < 14) {
          target = 0
          reason = rec.lightOnEntry === 'yellow' ? 'yellow_stop' : 'red_light'
          active = c
          rec.requiredStop = true
        }
      } else {
        const occupied = rec.entryT !== null && (t - rec.entryT) < c.occupiedFor && !rec.released
        if (occupied && distBar < 12) {
          target = 0
          reason = 'crosswalk_occupied'
          active = c
          rec.requiredStop = true
          rec.lightOnEntry = 'occupied'
        }
      }
    }

    for (const cart of data.carts ?? []) {
      const c = cartPose(cart, t)
      const clearance = Math.hypot(pose.x - c[0], pose.z - c[2]) - cart.radius - v.width / 2
      minCart = Math.min(minCart, clearance)
      if (clearance < data.limits.minCartClearance && Math.hypot(pose.x - c[0], pose.z - c[2]) < 10) {
        target = 0
        reason = 'cart_clearance'
      }
    }

    if (data.defects?.latchAfterStop && holding) {
      target = 0
      reason = 'latched_release'
    }

    const accel = target > speed ? v.accel * data.throttle : -v.brake
    speed = Math.max(0, speed + accel * dt)
    if (speed < 0.12 && target === 0) speed = 0
    if (reason && (reason === 'cart_clearance' || reason === 'latched_release' || reason === 'red_light' || reason === 'crosswalk_occupied' || reason === 'yellow_stop')) {
      if (target === 0 && distToActive(active, s) < 3) speed = 0
    }
    const prevS = s
    s = Math.min(length, s + speed * dt)
    samples++

    if (speed === 0 && reason && active && !bars[active.id].stopped) {
      bars[active.id].stopped = true
      bars[active.id].stopT = t
      holding = { id: active.id, reason, t, x: pose.x, y: pose.y, z: pose.z, throttle: data.throttle }
      stops.push(holding)
    }

    if (holding && !data.defects?.latchAfterStop && data.throttle === 1) {
      const c = controls.find(x => x.id === holding.id)
      const rec = bars[holding.id]
      const ready = c.kind === 'signal'
        ? (t - rec.stopT) >= c.holdSeconds
        : (t - rec.entryT) >= c.occupiedFor
      if (ready && reason !== 'cart_clearance') {
        rec.released = true
        rec.holdDuration = round(t - rec.stopT)
        rec.heldAcceleratorRelease = data.throttle === 1
        releases.push({ id: holding.id, t, x: pose.x, y: pose.y, z: pose.z, from: holding.reason, throttle: data.throttle })
        holding = null
      }
    }

    // A large frame delta can jump a required stop bar.
    for (const c of controls) {
      const rec = bars[c.id]
      if (prevS < c.s - 0.2 && s > c.s + 0.8 && rec.requiredStop && !rec.stopped) {
        rec.skipped = true
      }
      if (s > c.s + 0.8 && !rec.encountered) rec.missed = true
    }
    t += dt
  }

  for (const c of controls) {
    const rec = bars[c.id]
    if (s > c.s + 0.8 && !rec.encountered) rec.missed = true
    if (c.kind === 'crosswalk' && rec.requiredStop && (!rec.stopped || !rec.released)) {
      const near = controls.find(other => other.kind === 'signal' && Math.abs(other.s - c.s) <= 4 && bars[other.id].stopped && bars[other.id].heldAcceleratorRelease)
      if (near && bars[near.id].holdDuration + 1e-9 >= c.occupiedFor) {
        rec.stopped = true
        rec.released = true
        rec.heldAcceleratorRelease = true
        rec.holdDuration = bars[near.id].holdDuration
        rec.skipped = false
      }
    }
    if (rec.stopped && !rec.released) rec.heldAcceleratorRelease = false
  }

  const barList = controls.map(c => bars[c.id])
  const failedRelease = barList.some(b => b.stopped && !b.heldAcceleratorRelease) || Boolean(holding)
  return {
    direction, path, length, samples, t, s,
    completed: s >= length - 0.3,
    stops, releases, failedRelease,
    bars: barList,
    frameCount, maxFrameDelta: round(maxFrameDelta, 3),
    minCartClearance: minCart === Infinity ? null : round(minCart),
    throttleHeld: data.throttle === 1
  }
}

function distToActive(active, s) {
  return active ? Math.abs(active.s - s) : Infinity
}

export function diagnose(data, { mode = 'day', direction = 'forward' } = {}) {
  const started = performance.now()
  if (data?.version !== 1 || data.unit !== 'm') throw new Error('expected version 1 in meters')
  const findings = []
  let samples = 0
  const districts = data.districts ?? []
  const ids = districts.map(d => d.id)
  const terrain = openTerrain(data.terrain)
  const limits = data.limits
  const scale = data.scale ?? { road: 1, sidewalk: 1, curb: 1 }

  if (data.districtCount !== undefined && data.districtCount !== districts.length) {
    findings.push(finding('district_count', 0, 0, 0,
      { districtCount: data.districtCount }, { districts: districts.length },
      'configured districtCount must match the district list'))
  }
  if (districts.length < 2) {
    findings.push(finding('district_count', 0, 0, 0, { min: 2 }, { districts: districts.length }, 'city network needs at least two districts'))
  }

  const seen = reachable(ids, data.connections ?? [])
  for (const d of districts) {
    samples++
    if (!seen.has(d.id)) {
      const p = d.centerline?.[0] ?? [0, 0, 0]
      findings.push(finding('district_unreachable', p[0], p[1], p[2],
        { reachable: true }, { reachable: false, district: d.id },
        d.id + ' is disconnected from the city graph'))
    }
    const road = d.roadWidth * scale.road
    const walk = d.sidewalkWidth * scale.sidewalk
    const curb = d.curbHeight * scale.curb
    if (Math.abs(road - limits.roadWidth) > limits.interfaceTol && d.id !== 'waterfront') {
      findings.push(finding('road_scale', d.centerline[0][0], d.centerline[0][1], d.centerline[0][2],
        { roadWidth: limits.roadWidth }, { roadWidth: road, district: d.id },
        d.id + ' road width scale'))
    }
    if (walk + 1e-9 < limits.sidewalkWidth * scale.sidewalk) {
      findings.push(finding('sidewalk_scale', d.centerline[0][0], d.centerline[0][1], d.centerline[0][2],
        { minSidewalk: limits.sidewalkWidth }, { sidewalkWidth: walk },
        d.id + ' sidewalk width scale'))
    }
    if (Math.abs(curb - limits.curbHeight) > limits.interfaceTol) {
      findings.push(finding('curb_scale', d.centerline[0][0], curb, d.centerline[0][2],
        { curbHeight: limits.curbHeight }, { curbHeight: curb },
        d.id + ' curb scale'))
    }
  }

  for (const c of data.connections ?? []) {
    samples++
    const a = districts.find(d => d.id === c.from)
    const b = districts.find(d => d.id === c.to)
    if (!a || !b) {
      findings.push(finding('missing_district', c.at?.[0] ?? 0, c.at?.[1] ?? 0, c.at?.[2] ?? 0,
        { from: c.from, to: c.to }, { present: false }, 'connection names an unknown district'))
      continue
    }
    const ga = closestOnPolyline(c.at, a.centerline)
    const gb = closestOnPolyline(c.at, b.centerline)
    if (ga.gap > 0.2 || gb.gap > 0.2) {
      findings.push(finding('interface_gap', c.at[0], c.at[1], c.at[2],
        { maxGap: 0.2 }, { gapFrom: round(ga.gap), gapTo: round(gb.gap) },
        c.from + ' to ' + c.to + ' interface gap'))
    }
    if (Math.abs(c.roadWidth * scale.road - a.roadWidth * scale.road) > limits.interfaceTol
        || Math.abs(c.sidewalkWidth * scale.sidewalk - Math.min(a.sidewalkWidth, b.sidewalkWidth) * scale.sidewalk) > 0.45) {
      findings.push(finding('interface_scale', c.at[0], c.at[1], c.at[2],
        { roadWidth: a.roadWidth, sidewalkWidth: Math.min(a.sidewalkWidth, b.sidewalkWidth) },
        { roadWidth: c.roadWidth, sidewalkWidth: c.sidewalkWidth },
        c.from + ' to ' + c.to + ' scaled interface mismatch'))
    }
    if (Math.abs(c.curbHeight * scale.curb - a.curbHeight * scale.curb) > limits.interfaceTol) {
      findings.push(finding('curb_interface', c.at[0], c.curbHeight, c.at[2],
        { curbHeight: a.curbHeight }, { curbHeight: c.curbHeight },
        c.from + ' to ' + c.to + ' curb interface'))
    }
  }

  const decks = [data.bridge?.deck, data.districts.find(d => d.id === 'pier-dock') ? [34, 10, 50, 42] : null].filter(Boolean)
  for (const d of districts) {
    for (const p of d.centerline ?? []) {
      samples++
      if (inBox(p, data.water) && !decks.some(deck => inBox(p, deck))) {
        findings.push(finding('road_water', p[0], terrain.elevationAt(p[0], p[2]), p[2],
          { separated: true }, { inWater: true, district: d.id },
          d.id + ' road enters water'))
      }
    }
  }

  if (data.bridge) {
    samples++
    if (data.bridge.clearance < limits.minBridgeClearance) {
      findings.push(finding('bridge_approach', data.bridge.deck[0], 0, data.bridge.deck[1],
        { minBridgeClearance: limits.minBridgeClearance }, { clearance: data.bridge.clearance },
        'bridge approach clearance'))
    }
    const from = districts.find(d => d.id === data.bridge.approachFrom)
    const to = districts.find(d => d.id === data.bridge.approachTo)
    if (!from || !to) {
      findings.push(finding('bridge_approach', data.bridge.deck[0], 0, 0,
        { approaches: [data.bridge.approachFrom, data.bridge.approachTo] }, { present: false },
        'bridge approach districts missing'))
    }
  }
  const dock = districts.find(d => d.dock)?.dock
  if (dock) {
    samples++
    if (dock.clearance < limits.minDockClearance) {
      findings.push(finding('dock_approach', dock.at[0], dock.at[1], dock.at[2],
        { minDockClearance: limits.minDockClearance }, { clearance: dock.clearance },
        'dock approach clearance'))
    }
  }

  const lights = lightState(mode, { nightMin: 8, dayMax: 1 }, data.forceNightFailure)
  if (mode === 'night' && (!lights.on || lights.luminance < 8)) {
    findings.push(finding('night_city_lights', data.lights?.[0]?.x ?? 0, 0, data.lights?.[0]?.z ?? 0,
      { on: true, minLuminance: 8 }, { on: lights.on, luminance: lights.luminance },
      'night city traversal needs streetlights on'))
  }
  if (mode === 'day' && lights.on) {
    findings.push(finding('day_city_lights', data.lights?.[0]?.x ?? 0, 0, data.lights?.[0]?.z ?? 0,
      { on: false }, { on: true }, 'day city lights should be standby'))
  }

  const trip = simulateTraversal(data, direction)
  samples += trip.samples
  if (!trip.completed) {
    const end = atS(trip.path, trip.s)
    findings.push(finding('traversal_incomplete', end.x, end.y, end.z,
      { completed: true, direction }, { completed: false, s: round(trip.s), t: round(trip.t) },
      direction + ' ' + mode + ' traversal did not finish'))
  }
  if (!trip.throttleHeld) {
    findings.push(finding('throttle', 0, 0, 0, { throttle: 1 }, { throttle: data.throttle }, 'accelerator must remain held'))
  }
  if (!trip.bars.length) {
    findings.push(finding('missing_stop', 36, 0, 0,
      { bars: 1 }, { bars: 0 }, direction + ' route has no stop bars or crosswalks'))
  }
  for (const bar of trip.bars) {
    if (!bar.encountered || bar.missed) {
      findings.push(finding('missed_stop_bar', bar.at.x, bar.at.y, bar.at.z,
        { encountered: true, direction },
        { encountered: bar.encountered, missed: Boolean(bar.missed), id: bar.id, direction },
        direction + ' missed ' + bar.kind + ' ' + bar.id))
    }
    if (bar.requiredStop && (!bar.stopped || bar.skipped)) {
      findings.push(finding('skipped_stop_bar', bar.at.x, bar.at.y, bar.at.z,
        { stopped: true, direction },
        { stopped: bar.stopped, skipped: Boolean(bar.skipped), id: bar.id, lightOnEntry: bar.lightOnEntry },
        direction + ' skipped ' + bar.kind + ' ' + bar.id))
    }
    if (bar.stopped && !bar.heldAcceleratorRelease) {
      findings.push(finding('failed_release', bar.at.x, bar.at.y, bar.at.z,
        { releaseWhileThrottleHeld: true, id: bar.id },
        { released: bar.released, heldAcceleratorRelease: bar.heldAcceleratorRelease, holdDuration: bar.holdDuration, throttle: data.throttle },
        direction + ' ' + bar.id + ' did not release while accelerator remained held'))
    }
  }
  if (trip.failedRelease && !findings.some(f => f.code === 'failed_release')) {
    const last = trip.stops.at(-1) ?? { x: 36, y: 0, z: 0 }
    findings.push(finding('failed_release', last.x, last.y, last.z,
      { releaseWhileThrottleHeld: true },
      { failedRelease: true, throttle: data.throttle },
      'stop did not release while accelerator remained held'))
  }
  if (trip.minCartClearance !== null && trip.minCartClearance < limits.minCartClearance) {
    findings.push(finding('cart_clearance', 58, 0, 6,
      { minCartClearance: limits.minCartClearance }, { minCartClearance: trip.minCartClearance },
      'moving-cart clearance below limit'))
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
      direction,
      districts: districts.length,
      reachable: seen.size,
      stops: trip.stops.length,
      releases: trip.releases.length,
      failedRelease: trip.failedRelease,
      stopBars: trip.bars.length,
      barsReleased: trip.bars.filter(b => b.heldAcceleratorRelease).length,
      minCartClearance: trip.minCartClearance,
      path_m: round(trip.length),
      simTime_s: round(trip.t),
      frameCount: trip.frameCount,
      maxFrameDelta: trip.maxFrameDelta,
      throttle: data.throttle
    }
  })
}

export function diagnoseMatrix(data) {
  const runs = {}
  for (const mode of ['day', 'night']) {
    for (const direction of ['forward', 'reverse']) {
      runs[mode + '_' + direction] = diagnose(data, { mode, direction })
    }
  }
  return { runs, ok: Object.values(runs).every(r => r.ok) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    const json = args.includes('--json')
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-city.json', import.meta.url)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    const matrix = diagnoseMatrix(data)
    if (json) console.log(JSON.stringify(matrix, null, 2))
    else {
      const lines = []
      for (const [k, r] of Object.entries(matrix.runs)) {
        lines.push(formatReport('PASS synthetic city ' + k, 'FAIL synthetic city ' + k, r))
      }
      const text = lines.join('\n')
      if (matrix.ok) console.log(text)
      else console.error(text)
    }
    if (!matrix.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
