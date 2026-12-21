// Offline traffic-signal and intersection controller (issue #1).
// Synthetic timings and geometry only. Not a live-game signal driver.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report } from './grok-diag.mjs'

const PHASES = [
  { id: 'ew_green', ew: 'green', ns: 'red', pedEW: 'walk', pedNS: 'dont_walk' },
  { id: 'ew_yellow', ew: 'yellow', ns: 'red', pedEW: 'clear', pedNS: 'dont_walk' },
  { id: 'all_red_ew', ew: 'red', ns: 'red', pedEW: 'dont_walk', pedNS: 'dont_walk' },
  { id: 'ns_green', ew: 'red', ns: 'green', pedEW: 'dont_walk', pedNS: 'walk' },
  { id: 'ns_yellow', ew: 'red', ns: 'yellow', pedEW: 'dont_walk', pedNS: 'clear' },
  { id: 'all_red_ns', ew: 'red', ns: 'red', pedEW: 'dont_walk', pedNS: 'dont_walk' }
]

export function phaseDurations(timings) {
  return {
    ew_green: timings.green,
    ew_yellow: timings.yellow,
    all_red_ew: timings.allRed,
    ns_green: timings.green,
    ns_yellow: timings.yellow,
    all_red_ns: timings.allRed
  }
}

export function createController(data) {
  const timings = data.timings
  const durations = phaseDurations(timings)
  let t = 0
  const cycle = PHASES.reduce((s, p) => s + durations[p.id], 0)

  function phaseAt(time) {
    let u = ((time % cycle) + cycle) % cycle
    for (const p of PHASES) {
      if (u < durations[p.id] - 1e-12) return { ...p, elapsed: u, remaining: durations[p.id] - u }
      u -= durations[p.id]
    }
    return { ...PHASES[0], elapsed: 0, remaining: durations.ew_green }
  }

  function snapshot(time = t) {
    const phase = phaseAt(time)
    if (data.forceConflictGreen) {
      return { ...phase, ew: 'green', ns: 'green', time, cycle }
    }
    return { ...phase, time, cycle }
  }

  return {
    cycle,
    tick(dt) { t += dt; return snapshot() },
    snapshot,
    signal(axis, time = t) {
      const s = snapshot(time)
      return axis === 'ew' ? s.ew : s.ns
    },
    pedestrian(axis, time = t) {
      const s = snapshot(time)
      return axis === 'ew' ? s.pedEW : s.pedNS
    }
  }
}

export function stoppingDistance(speed, decel) {
  return (speed * speed) / (2 * decel)
}

export function decideApproach({ signal, distanceToStop, speed, yellowCommitDistance, safeStopDecel }) {
  if (signal === 'green') return { action: 'go', stop: false, release: true }
  if (signal === 'red') return { action: 'stop', stop: true, release: false }
  const canStop = distanceToStop >= stoppingDistance(speed, safeStopDecel)
  if (signal === 'yellow' && (distanceToStop <= yellowCommitDistance || !canStop)) {
    return { action: 'commit', stop: false, release: true }
  }
  return { action: 'safe_stop', stop: true, release: false }
}

export function simulateProbe(data) {
  const ctl = createController(data)
  const approach = data.approaches.find(a => a.id === data.probe.approach)
  const dt = 0.05
  // Start at the first EW red so the probe meets a stop line, then a green release.
  let time = data.timings.green + data.timings.yellow + data.timings.allRed
  const start = time
  let stopped = false
  let releasedAt = null
  let sawRed = false
  let sawGreenRelease = false
  const samples = []
  const horizon = start + ctl.cycle + 2
  while (time <= horizon) {
    const signal = ctl.signal(approach.axis, time)
    const dist = Math.max(0, data.probe.distanceToStop - Math.max(0, time - data.probe.arriveAt) * data.probe.speed)
    const decision = decideApproach({
      signal,
      distanceToStop: dist,
      speed: data.probe.speed,
      yellowCommitDistance: data.yellowCommitDistance,
      safeStopDecel: data.safeStopDecel
    })
    if (signal === 'red' && dist <= 0.4) {
      stopped = true
      sawRed = true
    }
    if (signal === 'green') {
      if (data.latchStopAfterGreen && sawRed) {
        stopped = true
      } else if (stopped || decision.release) {
        if (stopped) {
          releasedAt = time
          sawGreenRelease = true
        }
        stopped = false
      }
    }
    samples.push({ time, signal, stopped, action: decision.action, dist })
    time += dt
  }
  return { ctl, samples, stopped, releasedAt, sawRed, sawGreenRelease, approach }
}

export function diagnose(data) {
  const started = performance.now()
  if (data?.version !== 1 || data.unit !== 'm') throw new Error('expected version 1 in meters')
  const findings = []
  const ix = data.intersection
  const ctl = createController(data)
  let samples = 0

  // Phase colours and all-red clearance.
  const seen = new Set()
  for (let t = 0; t < ctl.cycle; t += 0.05) {
    const s = ctl.snapshot(t)
    samples++
    seen.add(s.ew); seen.add(s.ns)
    if (s.ew === 'green' && s.ns === 'green') {
      findings.push(finding('conflicting_phase', ix.x, ix.y, ix.z,
        { ew: 'not both green', ns: 'not both green' },
        { ew: s.ew, ns: s.ns, phase: s.id, time: t },
        'conflicting-phase lockout failed'))
      break
    }
    if ((s.id === 'all_red_ew' || s.id === 'all_red_ns') && (s.ew !== 'red' || s.ns !== 'red')) {
      findings.push(finding('all_red_clearance', ix.x, ix.y, ix.z,
        { ew: 'red', ns: 'red' }, { ew: s.ew, ns: s.ns, phase: s.id },
        'all-red clearance missing'))
    }
    // NS-walking pedestrians cross the EW road; EW-walking pedestrians cross the NS road.
    if (s.pedNS === 'walk' && s.ew !== 'red') {
      findings.push(finding('crosswalk_yield', ix.x, ix.y, ix.z + 5,
        { vehicleEW: 'red', pedNS: 'walk' }, { vehicleEW: s.ew, pedNS: s.pedNS },
        'pedestrian walk without vehicle yield'))
    }
    if (s.pedEW === 'walk' && s.ns !== 'red') {
      findings.push(finding('crosswalk_yield', ix.x - 5, ix.y, ix.z,
        { vehicleNS: 'red', pedEW: 'walk' }, { vehicleNS: s.ns, pedEW: s.pedEW },
        'pedestrian walk without vehicle yield'))
    }
  }
  for (const color of ['red', 'yellow', 'green']) {
    if (!seen.has(color)) {
      findings.push(finding('missing_phase', ix.x, ix.y, ix.z,
        { color }, { seen: [...seen] }, 'signal never showed ' + color))
    }
  }

  const probe = simulateProbe(data)
  samples += probe.samples.length
  const stop = probe.approach.stop
  if (!probe.sawRed) {
    findings.push(finding('stop_line', stop[0], stop[1], stop[2],
      { stoppedOnRed: true }, { stoppedOnRed: false },
      'vehicle did not hold the stop line on red'))
  }
  if (probe.sawRed && !probe.sawGreenRelease) {
    findings.push(finding('latched_stop', stop[0], stop[1], stop[2],
      { releaseOnGreen: true, stopped: false },
      { releaseOnGreen: probe.sawGreenRelease, stopped: probe.stopped, releasedAt: probe.releasedAt },
      'stop flag remained latched after green'))
  }

  // Yellow commit vs safe stop, independent of the probe clock.
  const far = decideApproach({
    signal: 'yellow', distanceToStop: 30, speed: 8,
    yellowCommitDistance: data.yellowCommitDistance, safeStopDecel: data.safeStopDecel
  })
  const near = decideApproach({
    signal: 'yellow', distanceToStop: 4, speed: 12,
    yellowCommitDistance: data.yellowCommitDistance, safeStopDecel: data.safeStopDecel
  })
  if (far.action !== 'safe_stop') {
    findings.push(finding('yellow_decision', stop[0], stop[1], stop[2],
      { farYellow: 'safe_stop' }, { farYellow: far.action },
      'yellow-zone safe stop failed'))
  }
  if (near.action !== 'commit') {
    findings.push(finding('yellow_decision', stop[0], stop[1], stop[2],
      { nearYellow: 'commit' }, { nearYellow: near.action },
      'yellow-zone commit failed'))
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
      cycle_s: ctl.cycle,
      greenRelease: probe.sawGreenRelease,
      releasedAt: probe.releasedAt
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    const json = args.includes('--json')
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-signals.json', import.meta.url)
    const result = diagnose(JSON.parse(readFileSync(path, 'utf8')))
    const text = formatReport('PASS synthetic traffic-signal controller', 'FAIL synthetic traffic-signal controller', result)
    if (json) console.log(JSON.stringify(result, null, 2))
    else if (result.ok) console.log(text)
    else console.error(text)
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
