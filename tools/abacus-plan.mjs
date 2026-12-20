// Text plan views of the synthetic site (1 cell = 1 m): before/after streetscape and night lighting.
// Usage: node tools/abacus-plan.mjs [before|after|night-fast|night-ultra|day]
import { pathToFileURL } from 'node:url'
import { load, illuminance, lampOn } from './abacus-streetscape.mjs'

const fill = (grid, r, ch, x0, z1) => {
  for (let z = Math.floor(r[1]); z < Math.ceil(r[3]); z++) for (let x = Math.floor(r[0]); x < Math.ceil(r[2]); x++) {
    const row = z1 - 1 - z, col = x - x0
    if (grid[row]?.[col] !== undefined) grid[row][col] = ch
  }
}
const cell = ([x, z]) => [Math.floor(x), Math.floor(z), Math.floor(x) + 1, Math.floor(z) + 1]

export function plan(site, street, view = 'after') {
  const [x0, x1, z0, z1] = [-36, 36, -6, 24]
  const grid = Array.from({length: z1 - z0}, () => Array(x1 - x0).fill(' '))
  for (const p of site.parcels) fill(grid, p, '.', x0, z1)
  fill(grid, site.water, '~', x0, z1)
  for (const s of site.sections) { fill(grid, s.road, '=', x0, z1); fill(grid, s.walk, '-', x0, z1) }
  fill(grid, site.deck, '#', x0, z1)
  for (const s of site.sections) { fill(grid, s.road, s.id === 'span' ? '#' : '=', x0, z1); fill(grid, s.walk, '-', x0, z1) }
  for (const p of site.props) fill(grid, p, 'P', x0, z1)
  if (view !== 'before') {
    for (const c of street.clear) fill(grid, c.rect, c.kind === 'driveway' ? 'D' : ':', x0, z1)
    for (const h of street.houses) fill(grid, h.footprint, 'H', x0, z1)
    for (const it of street.items) if (it.kind === 'curb' || it.kind === 'shrub') fill(grid, it.rect, it.kind === 'curb' ? '_' : 'b', x0, z1)
    for (const it of street.items) {
      if (it.at) fill(grid, cell(it.at), {tree: 'T', lamp: 'L', sign: 'S'}[it.kind], x0, z1)
    }
  }
  if (view.startsWith('night') || view === 'day') {
    const sun = view === 'day' ? 45 : -20
    const mode = street.quality[view.endsWith('fast') ? 'fast' : 'ultra']
    for (const [i, parcel] of site.parcels.entries()) {
      const cam = [(parcel[0] + parcel[2]) / 2, site.routes.pedestrian.z]
      const lamps = street.items.filter(l => l.kind === 'lamp')
        .sort((a, b) => Math.hypot(a.at[0] - cam[0], a.at[1] - cam[1]) - Math.hypot(b.at[0] - cam[0], b.at[1] - cam[1]))
        .slice(0, mode.maxDynamicLights)
      const lit = lampOn(street, sun) ? lamps : []
      // Lux band along the pedestrian route row of this parcel's view: 0-9 => lux/2 capped.
      const row = z1 - 1 - Math.floor(site.routes.pedestrian.z)
      for (let x = parcel[0]; x < parcel[2]; x++) grid[row][x - x0] = String(Math.min(9, Math.floor(illuminance([x + 0.5, cam[1]], lit) / 2)))
      void i
    }
  }
  return grid.map(r => r.join('').trimEnd()).join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [site, street] = load(new URL('../fixtures/crossing.json', import.meta.url), new URL('../fixtures/abacus-streetscape.json', import.meta.url))
  console.log(plan(site, street, process.argv[2] ?? 'after'))
}
