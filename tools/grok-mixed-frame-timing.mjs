// Offline mixed-frame timing diagnostic (issue #1).
// Pure synthetic math. No network, telemetry, or runtime hooks.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report, round } from './grok-diag.mjs'
import { simulateTraversal } from './grok-city-network.mjs'

function expandFrames(plan) {
  const frames = []
  for (const step of plan ?? []) {
    for (let i = 0; i < step.count; i++) frames.push(step.dtMs / 1000)
  }
  return frames
}

export function diagnose(spec) {
  const started = performance.now()
  if (spec?.version !== 1 || spec.unit !== 'm') throw new Error('expected version 1 in meters')
  const cityPath = new URL('../fixtures/' + (spec.city ?? 'grok-city.json'), import.meta.url)
  const city = JSON.parse(readFileSync(cityPath, 'utf8'))
  if (spec.defects) city.defects = { ...(city.defects ?? {}), ...spec.defects }
  const frames = expandFrames(spec.framePlan)
  if (!frames.length) throw new Error('framePlan required')
  const direction = spec.direction ?? 'forward'
  const trip = simulateTraversal(city, direction, frames)
  const findings = []
  const maxMs = Math.max(...(spec.framePlan ?? []).map(s => s.dtMs))

  if (!trip.bars.length) {
    findings.push(finding('missing_stop', 36, 0, 0, { bars: 1 }, { bars: 0 }, 'no stop bars in mixed-frame run'))
  }
  for (const bar of trip.bars) {
    if (!bar.encountered || bar.missed || (bar.requiredStop && !bar.stopped)) {
      findings.push(finding('mixed_frame_skip', bar.at.x, bar.at.y, bar.at.z,
        { encountered: true, stopped: bar.requiredStop },
        { encountered: bar.encountered, stopped: bar.stopped, id: bar.id, maxFrameDeltaMs: maxMs },
        'mixed-frame run missed or skipped ' + bar.id))
    }
    if ((bar.stopped || bar.requiredStop) && !bar.heldAcceleratorRelease) {
      findings.push(finding('mixed_frame_release', bar.at.x, bar.at.y, bar.at.z,
        { heldAcceleratorRelease: true },
        { heldAcceleratorRelease: false, holdDuration: bar.holdDuration, id: bar.id },
        bar.id + ' failed to release under mixed frames'))
    }
  }
  if (trip.minCartClearance !== null && trip.minCartClearance < city.limits.minCartClearance) {
    findings.push(finding('cart_clearance', 58, 0, 6,
      { minCartClearance: city.limits.minCartClearance },
      { minCartClearance: trip.minCartClearance },
      'moving-cart clearance below limit under mixed frames'))
  }
  if (!trip.completed) {
    findings.push(finding('traversal_incomplete', 0, 0, 0,
      { completed: true }, { completed: false, s: round(trip.s), frames: trip.frameCount },
      'mixed-frame traversal did not finish'))
  }

  return report({
    ok: findings.length === 0,
    findings,
    samples: trip.samples,
    started,
    measurements: {
      direction,
      frameCount: trip.frameCount,
      maxFrameDeltaMs: maxMs,
      maxFrameDelta: trip.maxFrameDelta,
      stops: trip.stops.length,
      releases: trip.releases.length,
      stopBars: trip.bars.length,
      barsReleased: trip.bars.filter(b => b.heldAcceleratorRelease).length,
      minCartClearance: trip.minCartClearance,
      path_m: round(trip.length),
      simTime_s: round(trip.t),
      bars: trip.bars.map(b => ({
        id: b.id,
        kind: b.kind,
        holdDuration: b.holdDuration,
        released: b.heldAcceleratorRelease,
        lightOnEntry: b.lightOnEntry
      }))
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2)
    const json = args.includes('--json')
    const path = args.find(a => !a.startsWith('--')) ?? new URL('../fixtures/grok-mixed-frame.json', import.meta.url)
    const result = diagnose(JSON.parse(readFileSync(path, 'utf8')))
    const text = formatReport('PASS synthetic mixed-frame timing', 'FAIL synthetic mixed-frame timing', result)
      + '\n' + (result.measurements.bars ?? []).map(b =>
        'bar ' + b.id + ' ' + b.kind + ' entry=' + b.lightOnEntry
        + ' hold_s=' + b.holdDuration + ' released=' + b.released
      ).join('\n')
    if (json) console.log(JSON.stringify(result, null, 2))
    else if (result.ok) console.log(text)
    else console.error(text)
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
