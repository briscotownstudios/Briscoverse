import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const pair = a => Array.isArray(a) && a.length === 2 && a.every(Number.isFinite)
const box = a => Array.isArray(a) && a.length === 4 && a.every(Number.isFinite)
  && a[0] < a[2] && a[1] < a[3]
const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]

export function check(data) {
  const errors = []
  if (data?.version !== 1 || data.unit !== 'm') return ['expected version 1 in meters']
  const {water, deck, sections, parcels, props, routes} = data
  if (!box(water) || !box(deck) || !Array.isArray(parcels) || !parcels.every(box)
      || !Array.isArray(props) || !props.every(box)) return ['invalid site rectangles']
  if (!Array.isArray(sections) || sections.length !== 3
      || !sections.every((s,i) => s?.id === ['left','span','right'][i]
        && box(s.road) && box(s.walk) && pair(s.elevation))) return ['invalid crossing sections']
  if (!['pedestrian','vehicle'].every(k => Number.isFinite(routes?.[k]?.z)
      && Number.isFinite(routes[k].radius) && routes[k].radius > 0)) return ['invalid route envelopes']

  if (!(deck[0] <= water[0] && deck[2] >= water[2] && deck[1] > water[1] && deck[3] < water[3]))
    errors.push('deck must span both banks')
  for (const [i,s] of sections.entries()) {
    const prev = sections[i-1]
    if (s.road[0] !== s.walk[0] || s.road[2] !== s.walk[2] || s.road[3] !== s.walk[1])
      errors.push(s.id + ' road and sidewalk do not meet')
    if (prev && prev.elevation[1] !== s.elevation[0]) errors.push(s.id + ' elevation discontinuity')
    for (const [lane,route] of [['road',routes.vehicle],['walk',routes.pedestrian]]) {
      const b = s[lane], name = s.id + ' ' + lane
      if (prev && prev[lane][2] !== b[0]) errors.push(name + ' seam at x=' + b[0] + ', expected ' + prev[lane][2])
      if (route.z - route.radius < b[1] || route.z + route.radius > b[3])
        errors.push(name + ' insufficient lateral clearance')
      if (i === 1 ? !inside(b,deck) : overlap(b,water)) errors.push(name + ' unsupported crossing')
    }
  }
  const reserved = [deck,water,...sections.flatMap(s => [s.road,s.walk])]
  for (const [i,p] of parcels.entries()) {
    if (reserved.some(b => overlap(p,b))) errors.push('parcel ' + i + ' crosses a reserved area')
    if (parcels.slice(0,i).some(b => overlap(p,b))) errors.push('overlapping parcel ' + i)
  }
  for (const [i,p] of props.entries()) {
    if (!parcels.some(b => inside(p,b))) errors.push('prop ' + i + ' outside parcels')
    if (props.slice(0,i).some(b => overlap(p,b))) errors.push('overlapping prop ' + i)
  }
  return errors
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const path = process.argv[2] ?? new URL('../fixtures/crossing.json',import.meta.url)
    const errors = check(JSON.parse(readFileSync(path,'utf8')))
    if (errors.length) {
      console.error(errors.join('\n'))
      process.exitCode = 1
    } else console.log('PASS synthetic crossing contract')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
