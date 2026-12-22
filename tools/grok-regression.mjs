// Day/night driving and walking regression runner (issue #1).
// Synthetic fixtures only. Not live-game verification.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { finding, formatReport, report } from './grok-diag.mjs'
import { diagnose as diagnoseDrive } from './grok-vehicle-driving.mjs'
import { diagnose as diagnoseInfra, lightState } from './grok-infrastructure-spec.mjs'
import { diagnose as diagnoseSignals } from './grok-traffic-signals.mjs'
import { diagnose as diagnoseNetwork } from './grok-road-network.mjs'
import { diagnose as diagnoseCity } from './grok-city-network.mjs'
import { diagnose as diagnoseMixed } from './grok-mixed-frame-timing.mjs'

const load = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))

export function walkRoute(infra, mode) {
  const findings = []
  const pts = infra.walk ?? []
  let samples = 0
  const need = ['city', 'bridge', 'stone-field', 'pier', 'dock']
  for (const id of need) {
    if (!pts.some(p => p.id === id)) {
      findings.push(finding('walk_leg', 0, 0, 0, { leg: id }, { present: false }, 'missing walk leg ' + id))
    }
  }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const dist = Math.hypot(b.x - a.x, b.z - a.z)
    const n = Math.max(1, Math.round(dist / 0.5))
    for (let k = 0; k <= n; k++) {
      samples++
      const x = a.x + (b.x - a.x) * k / n
      const z = a.z + (b.z - a.z) * k / n
      const y = a.y + (b.y - a.y) * k / n
      if (![x, y, z].every(Number.isFinite)) {
        findings.push(finding('walk_gap', x || 0, y || 0, z || 0, { finite: true }, { x, y, z }, 'non-finite walk sample'))
      }
    }
  }
  const lights = lightState(mode, infra.lightLimits, infra.forceNightFailure)
  if (mode === 'night' && (!lights.on || lights.luminance < infra.lightLimits.nightMin || lights.visibility < 1)) {
    const p = pts[0] ?? { x: 0, y: 0, z: 0 }
    findings.push(finding('night_walk_visibility', p.x, p.y, p.z,
      { lightsOn: true, signalVisible: true, crosswalkVisible: true },
      { lightsOn: lights.on, luminance: lights.luminance, visibility: lights.visibility },
      'night walking requires streetlights and visible signals/crosswalks'))
  }
  if (mode === 'day' && lights.on) {
    const p = pts[0] ?? { x: 0, y: 0, z: 0 }
    findings.push(finding('day_walk_lights', p.x, p.y, p.z,
      { lightsOn: false }, { lightsOn: true },
      'daytime streetlights should be off or standby'))
  }
  return { findings, samples, legs: pts.map(p => p.id) }
}

export function runRegression({ drive = load('grok-drive.json'), infra = load('grok-infrastructure.json'), signals = load('grok-signals.json'), network = load('grok-network.json'), city = load('grok-city.json'), mixed = load('grok-mixed-frame.json') } = {}) {
  const started = performance.now()
  const findings = []
  let samples = 0
  const results = {}

  const mixedRun = diagnoseMixed(mixed)
  samples += mixedRun.samples
  results.mixed_frame = mixedRun.ok
  if (!mixedRun.ok) findings.push(...mixedRun.findings)

  const signal = diagnoseSignals(signals)
  samples += signal.samples
  results.signals = signal.ok
  if (!signal.ok) findings.push(...signal.findings)

  for (const mode of ['day', 'night']) {
    const driven = diagnoseDrive(drive)
    samples += driven.samples
    results['drive_' + mode] = driven.ok
    if (!driven.ok) {
      findings.push(...driven.findings.map(f => ({ ...f, detail: mode + ' drive: ' + f.detail })))
    } else if (driven.measurements.unexplainedStops !== 0) {
      findings.push(finding('unexplained_stop', 0, 0, 0,
        { unexplainedStops: 0 }, { unexplainedStops: driven.measurements.unexplainedStops },
        mode + ' continuous-throttle drive'))
    }

    const built = diagnoseInfra(infra, mode)
    samples += built.samples
    results['infra_' + mode] = built.ok
    if (!built.ok) findings.push(...built.findings)

    const walked = walkRoute(infra, mode)
    samples += walked.samples
    results['walk_' + mode] = walked.findings.length === 0
    findings.push(...walked.findings)

    const net = diagnoseNetwork(network, mode)
    samples += net.samples
    results['network_' + mode] = net.ok
    if (!net.ok) findings.push(...net.findings.map(f => ({ ...f, detail: mode + ' network: ' + f.detail })))

    for (const direction of ['forward', 'reverse']) {
      const cityRun = diagnoseCity(city, { mode, direction })
      samples += cityRun.samples
      results['city_' + mode + '_' + direction] = cityRun.ok
      if (!cityRun.ok) findings.push(...cityRun.findings.map(f => ({ ...f, detail: mode + ' ' + direction + ' city: ' + f.detail })))
    }
  }

  const unique = []
  const keys = new Set()
  for (const f of findings) {
    const k = f.code + '|' + f.detail + '|' + f.at.x + '|' + f.at.z
    if (keys.has(k)) continue
    keys.add(k)
    unique.push(f)
  }

  const passCount = Object.values(results).filter(Boolean).length
  return report({
    ok: unique.length === 0,
    findings: unique,
    samples,
    started,
    measurements: {
      checks: Object.keys(results).length,
      passed: passCount,
      drive_day: results.drive_day,
      drive_night: results.drive_night,
      walk_day: results.walk_day,
      walk_night: results.walk_night,
      infra_day: results.infra_day,
      infra_night: results.infra_night,
      network_day: results.network_day,
      network_night: results.network_night,
      city_day_forward: results.city_day_forward,
      city_day_reverse: results.city_day_reverse,
      city_night_forward: results.city_night_forward,
      city_night_reverse: results.city_night_reverse,
      mixed_frame: results.mixed_frame,
      signals: results.signals
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const json = process.argv.includes('--json')
    const result = runRegression()
    const text = formatReport('PASS synthetic day/night driving and walking regression', 'FAIL synthetic day/night driving and walking regression', result)
    if (json) console.log(JSON.stringify(result, null, 2))
    else if (result.ok) console.log(text)
    else console.error(text)
    if (!result.ok) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
