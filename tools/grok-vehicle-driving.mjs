// Offline vehicle driving diagnostic for a synthetic city loop (issue #1).
// Continuous-throttle model only. Not a live-game physics or AI driver.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report, round } from './grok-diag.mjs'
import { createController, decideApproach } from './grok-traffic-signals.mjs'

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z)
}

export function buildPath(data) {
  const pts = []
  const push = (x, z, leg, radius = Infinity) => {
    const prev = pts.at(-1)
    if (prev && Math.hypot(x - prev.x, z - prev.z) < 1e-9) return
    pts.push({ x, z, y: 0, leg, radius })
  }
  const line = (a, b, leg) => {
    const n = Math.max(1, Math.round(dist(a, b) / 0.5))
    for (let i = 0; i <= n; i++) push(a.x + (b.x - a.x) * i / n, a.z + (b.z - a.z) * i / n, leg)
  }
  const w = Object.fromEntries(data.waypoints.map(p => [p.id, p]))
  line(w.city, w['bend-in'], 'outbound')
  const { cx, cz, radius } = data.bend
  const a0 = Math.atan2(w['bend-in'].z - cz, w['bend-in'].x - cx)
  const a1 = Math.atan2(w['bend-out'].z - cz, w['bend-out'].x - cx)
  const sweep = a1 - a0
  const steps = Math.max(8, Math.round(Math.abs(sweep) * radius / 0.5))
  for (let i = 0; i <= steps; i++) {
    const a = a0 + sweep * i / steps
    push(cx + radius * Math.cos(a), cz + radius * Math.sin(a), 'bend', radius)
  }
  line(w['bend-out'], w['return-east'], 'return')
  line(w['return-east'], w['return-west'], 'return')
  line(w['return-west'], w['city-return'], 'return')
  let s = 0
  pts[0].s = 0
  for (let i = 1; i < pts.length; i++) {
    s += dist(pts[i - 1], pts[i])
    pts[i].s = s
  }
  return pts
}

function atS(path, s) {
  if (s <= 0) return path[0]
  if (s >= path.at(-1).s) return path.at(-1)
  let i = 1
  while (i < path.length && path[i].s < s) i++
  const a = path[i - 1], b = path[i]
  const t = (s - a.s) / Math.max(1e-9, b.s - a.s)
  return {
    x: a.x + (b.x - a.x) * t,
    z: a.z + (b.z - a.z) * t,
    y: 0,
    leg: t < 0.5 ? a.leg : b.leg,
    radius: Math.min(a.radius, b.radius),
    s
  }
}

function heading(path, s) {
  const a = atS(path, Math.max(0, s - 0.4))
  const b = atS(path, s + 0.4)
  return Math.atan2(b.z - a.z, b.x - a.x)
}

export function simulateDrive(data) {
  const path = buildPath(data)
  const length = path.at(-1).s
  const vcfg = data.vehicle
  const dt = data.dt
  const ctl = createController({
    timings: data.signal.timings,
    forceConflictGreen: false
  })
  // Begin on EW red so the outbound trip meets the gate stop line.
  const signalOffset = data.signal.timings.green + data.signal.timings.yellow + data.signal.timings.allRed
  let t = 0
  let s = 0
  let speed = 0
  let stoppedLatch = false
  let samples = 0
  let legitimateStops = 0
  let unexplained = []
  let hold = 0
  let lastStopReason = null
  const visited = new Set()
  let leaderS = data.queue ? data.queue.leaderStart : null
  let leaderSpeed = data.queue ? 8 : 0
  let cartClearAt = null
  let queueReleased = false
  const log = []

  while (t < data.timeout && s < length - 0.4) {
    const pose = atS(path, s)
    visited.add(pose.leg)
    const signal = ctl.signal(data.signal.axis, t + signalOffset)
    const distStop = data.signal.stopX - pose.x
    const approachingGate = pose.leg === 'outbound' && pose.x < data.signal.stopX + 1 && pose.x > data.signal.stopX - 28
    let target = vcfg.cruise
    if (Number.isFinite(pose.radius)) target = Math.min(target, Math.sqrt(vcfg.latAccel * pose.radius))

    let reason = null
    if (approachingGate) {
      const decision = decideApproach({
        signal,
        distanceToStop: Math.max(0, distStop),
        speed: Math.max(speed, 0.1),
        yellowCommitDistance: data.signal.yellowCommitDistance,
        safeStopDecel: data.signal.safeStopDecel
      })
      if (decision.stop && distStop < 18) {
        target = 0
        reason = signal === 'red' ? 'red_light' : 'yellow_stop'
      }
      if (signal === 'green') stoppedLatch = false
      if (data.defects?.latchStopAfterGreen && stoppedLatch && pose.x >= data.signal.stopX - 1.2) {
        target = 0
        reason = 'latched_red'
      }
    }

    if (data.cart && pose.leg === 'outbound' && Math.abs(pose.x - data.cart.x) < 10) {
      if (cartClearAt === null) cartClearAt = t + data.cart.clearAfter
      const cartPresent = data.cart.deadlock || t < cartClearAt
      if (cartPresent) {
        target = 0
        reason = data.cart.deadlock ? 'cart_deadlock' : 'cart_yield'
      }
    }

    if (data.queue) {
      if (leaderS < data.signal.stopX - 0.3 && ctl.signal(data.signal.axis, t + signalOffset) === 'red') leaderSpeed = 0
      else leaderSpeed = Math.min(9, leaderSpeed + 2.5 * dt)
      leaderS += leaderSpeed * dt
      const gap = leaderS - s
      if (data.queue.stall && leaderSpeed > 1 && t > 8) {
        target = 0
        reason = 'queue_stall'
        queueReleased = false
      } else if (gap < data.queue.gap) {
        target = Math.min(target, Math.max(0, leaderSpeed - 0.4))
        if (target < 0.3) reason = reason ?? 'queue_gap'
      } else queueReleased = true
    }

    let x = pose.x, z = pose.z
    if (data.defects?.laneSnap && pose.leg === 'outbound' && pose.x > 30 && pose.x < 50) {
      z = 2.6
    }
    const hitBarrier = (data.barriers ?? []).find(b => Math.hypot(x - b.x, z - b.z) < b.radius + vcfg.width / 2)
    if (hitBarrier) {
      target = 0
      reason = hitBarrier.visible ? 'mapped_barrier' : 'invisible_barrier'
    }
    if (data.laneIntrusion && Math.hypot(x - data.laneIntrusion.x, z - data.laneIntrusion.z) < data.laneIntrusion.radius + vcfg.width / 2) {
      target = 0
      reason = 'lane_intrusion'
    }
    if (reason === 'invisible_barrier' || reason === 'lane_intrusion' || reason === 'cart_deadlock' || reason === 'queue_stall' || reason === 'latched_red') {
      speed = 0
    }

    const accel = target > speed ? vcfg.accel * data.throttle : -vcfg.brake
    speed = Math.max(0, speed + accel * dt)
    if (speed < 0.12 && target === 0) speed = 0
    s = Math.min(length, s + speed * dt)
    if (approachingGate && speed === 0 && pose.x >= data.signal.stopX - 1.5) stoppedLatch = true

    samples++
    if (speed === 0 && s < length - 0.4) {
      hold += dt
      lastStopReason = reason
      const legitimate = reason === 'red_light' || reason === 'yellow_stop' || reason === 'cart_yield' || reason === 'queue_gap' || reason === 'mapped_barrier'
      if (legitimate && hold <= dt + 1e-9) legitimateStops++
      if (!legitimate && hold >= 0.6) {
        unexplained.push({ t, x: pose.x, y: 0, z: pose.z, reason: reason ?? 'unexplained_stop', signal })
        hold = -999
      }
    } else hold = 0

    log.push({ t, s, speed, x, z, signal, reason })
    t += dt
  }

  return {
    path, length, samples, t, s, speed, visited: [...visited],
    legitimateStops, unexplained, log, queueReleased,
    completed: s >= length - 0.4
  }
}

export function diagnose(data) {
  const started = performance.now()
  if (data?.version !== 1 || data.unit !== 'm') throw new Error('expected version 1 in meters')
  const sim = simulateDrive(data)
  const findings = []
  const end = sim.log.at(-1) ?? { x: 0, z: 0 }

  if (!sim.visited.includes('outbound') || !sim.visited.includes('bend') || !sim.visited.includes('return')) {
    findings.push(finding('route_incomplete', end.x, 0, end.z,
      { legs: ['outbound', 'bend', 'return'] }, { legs: sim.visited },
      'loop missed city, gate, bend or return'))
  }
  if (!sim.completed) {
    findings.push(finding('loop_timeout', end.x, 0, end.z,
      { completed: true, timeout: data.timeout },
      { completed: false, s: round(sim.s), t: round(sim.t) },
      'continuous-throttle loop did not return to the city'))
  }

  const classOf = {
    latched_red: 'latched_red',
    invisible_barrier: 'invisible_barrier',
    cart_deadlock: 'cart_deadlock',
    queue_stall: 'queue_stall',
    lane_intrusion: 'lane_intrusion',
    unexplained_stop: 'unexplained_stop'
  }
  const seen = new Set()
  for (const e of sim.log) {
    const code = classOf[e.reason]
    if (!code || seen.has(code)) continue
    seen.add(code)
    findings.push(finding(code, e.x, 0, e.z,
      { stop: false, throttle: 1, releaseWhenClear: true },
      { stop: e.speed === 0, reason: e.reason, signal: e.signal, t: round(e.t) },
      'unexplained stop while accelerator held'))
  }
  for (const u of sim.unexplained) {
    const code = classOf[u.reason] ?? 'unexplained_stop'
    if (seen.has(code)) continue
    seen.add(code)
    findings.push(finding(code, u.x, u.y, u.z,
      { stop: false, throttle: 1, releaseWhenClear: true },
      { stop: true, reason: u.reason, signal: u.signal, t: round(u.t) },
      'unexplained stop while accelerator held'))
  }

  if (data.defects?.latchStopAfterGreen && !seen.has('latched_red')) {
    const p = sim.log.find(e => e.x >= data.signal.stopX - 1) ?? end
    findings.push(finding('latched_red', p.x, 0, p.z,
      { releaseOnGreen: true }, { releaseOnGreen: false },
      'failed green release'))
  }

  return report({
    ok: findings.length === 0,
    findings,
    samples: sim.samples,
    started,
    measurements: {
      path_m: round(sim.length),
      completed: sim.completed,
      legitimateStops: sim.legitimateStops,
      unexplainedStops: sim.unexplained.length,
      simTime_s: round(sim.t)
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    const json = args.includes('--json')
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-drive.json', import.meta.url)
    const result = diagnose(JSON.parse(readFileSync(path, 'utf8')))
    const text = formatReport('PASS synthetic continuous-throttle drive', 'FAIL synthetic continuous-throttle drive', result)
    if (json) console.log(JSON.stringify(result, null, 2))
    else if (result.ok) console.log(text)
    else console.error(text)
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
