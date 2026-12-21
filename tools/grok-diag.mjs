// Shared offline report helpers for grok-* diagnostics (issue #1).
// Synthetic fixtures only. Not live-game verification.
export const SCOPE = 'synthetic fixture results only; not real playable game verification'

export const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d

export function environment() {
  return { node: process.version, platform: process.platform, arch: process.arch }
}

export function finding(code, x, y, z, expected, actual, detail) {
  return {
    code,
    at: { x: round(x), y: y === null || y === undefined ? null : round(y), z: round(z) },
    expected,
    actual,
    detail
  }
}

export function report({ ok, findings, samples, started, measurements, kind = 'synthetic' }) {
  return {
    ok,
    findings,
    samples,
    runtimeMs: round(performance.now() - started, 3),
    environment: environment(),
    scope: SCOPE,
    kind,
    measurements: measurements ?? {}
  }
}

export function formatReport(titlePass, titleFail, result) {
  const lines = []
  lines.push(result.ok ? titlePass : titleFail)
  if (!result.ok) {
    for (const f of result.findings) {
      lines.push(
        f.code
        + ' at x=' + f.at.x + ' y=' + f.at.y + ' z=' + f.at.z
        + ' expected ' + JSON.stringify(f.expected)
        + ' actual ' + JSON.stringify(f.actual)
        + ' (' + f.detail + ')'
      )
    }
  }
  lines.push('samples: ' + result.samples)
  lines.push('runtime_ms: ' + result.runtimeMs)
  lines.push('environment: Node ' + result.environment.node + ' ' + result.environment.platform + ' ' + result.environment.arch)
  for (const [k, v] of Object.entries(result.measurements ?? {})) {
    if (v !== null && typeof v !== 'object') lines.push(k + ': ' + v)
  }
  lines.push('scope: ' + result.scope)
  return lines.join('\n')
}
