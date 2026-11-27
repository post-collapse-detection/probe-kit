// Default training scenario on the real site. Collapse locations are the
// real Copernicus grades; probes, gateways and survivors are made up.
import { makeRng, type Rng } from '../engine/rng'
import { SIM_PROBE_ID_MIN } from '../engine/format'
import type { Scenario, ProbeSpec, SurvivorSpec, GatewaySpec } from '../engine/sim'
import type { Placement } from '../engine/radio'
import type { SF } from '../engine/lora'
import { Grade, ringArea, pointInRing, type Site } from './site'

export interface ScenarioOptions {
  seed: number
  sf: SF
  probes: number
  survivors: number
}

export const DEFAULT_OPTIONS: ScenarioOptions = {
  seed: 2023,
  sf: 7,
  probes: 50,
  survivors: 10,
}

interface Block {
  r: number[]
  area: number
  w: number
  minx: number
  miny: number
  maxx: number
  maxy: number
}

function blocks(site: Site): Block[] {
  return site.buildings
    .filter((b) => b.g === Grade.DESTROYED || b.g === Grade.DAMAGED)
    .map((b) => {
      const xs = b.r.filter((_, i) => i % 2 === 0)
      const ys = b.r.filter((_, i) => i % 2 === 1)
      const area = ringArea(b.r)
      return {
        r: b.r,
        area,
        w: area * (b.g === Grade.DESTROYED ? 3 : 1),
        minx: Math.min(...xs),
        miny: Math.min(...ys),
        maxx: Math.max(...xs),
        maxy: Math.max(...ys),
      }
    })
    .filter((b) => b.area > 80)
}

function pickBlock(rng: Rng, bs: Block[]): Block {
  const total = bs.reduce((a, b) => a + b.w, 0)
  let r = rng() * total
  for (const b of bs) {
    r -= b.w
    if (r <= 0) return b
  }
  return bs[bs.length - 1]
}

function pointIn(rng: Rng, b: Block): [number, number] {
  for (let i = 0; i < 40; i++) {
    const x = b.minx + rng() * (b.maxx - b.minx)
    const y = b.miny + rng() * (b.maxy - b.miny)
    if (pointInRing(x, y, b.r)) return [x, y]
  }
  return [(b.minx + b.maxx) / 2, (b.miny + b.maxy) / 2]
}

export function buildScenario(site: Site, o: ScenarioOptions = DEFAULT_OPTIONS): Scenario {
  const rng = makeRng(o.seed)
  const bs = blocks(site)
  const mix: Placement[] = ['surface', 'surface', 'surface', 'inside-thin', 'inside-thin', 'inside-thin', 'inside-thick', 'inside-thick', 'pole', 'pole']

  const probes: ProbeSpec[] = []
  let tries = 0
  while (probes.length < o.probes && tries++ < o.probes * 200) {
    const [x, y] = pointIn(rng, pickBlock(rng, bs))
    // teams spread probes out; 18 m apart at least
    if (probes.some((p) => Math.hypot(p.x - x, p.y - y) < 18)) continue
    probes.push({
      id: SIM_PROBE_ID_MIN + probes.length + 1,
      x,
      y,
      placement: mix[Math.floor(rng() * mix.length)],
    })
  }

  // most survivors are within earshot of a probe, some are not (yet)
  const survivors: SurvivorSpec[] = []
  for (let i = 0; i < o.survivors; i++) {
    let x: number
    let y: number
    if (i < Math.ceil(o.survivors * 0.6) && probes.length) {
      const p = probes[Math.floor(rng() * probes.length)]
      const ang = rng() * Math.PI * 2
      const d = 1 + rng() * 5
      x = p.x + Math.cos(ang) * d
      y = p.y + Math.sin(ang) * d
    } else {
      ;[x, y] = pointIn(rng, pickBlock(rng, bs))
    }
    // about one in five can't tap or call (unconscious): only CO2 gives them away
    survivors.push({ x, y, conscious: i % 5 !== 2 })
  }

  return { seed: o.seed, sf: o.sf, probes, survivors, gateways: placeGateways(site, probes) }
}

// Two gateways on main roads, either side of the probe cluster.
function placeGateways(site: Site, probes: ProbeSpec[]): GatewaySpec[] {
  if (!probes.length) return [{ id: 1, x: 0, y: 0 }]
  const xs = probes.map((p) => p.x).sort((a, b) => a - b)
  const ys = probes.map((p) => p.y).sort((a, b) => a - b)
  const midY = ys[Math.floor(ys.length / 2)]
  const targets: [number, number][] = [
    [xs[Math.floor(xs.length * 0.2)], midY],
    [xs[Math.floor(xs.length * 0.8)], midY],
  ]
  const pts: [number, number][] = []
  for (const road of site.roads) {
    if (road.k !== 0) continue
    for (let i = 0; i < road.r.length; i += 2) pts.push([road.r[i], road.r[i + 1]])
  }
  return targets.map(([tx, ty], i) => {
    let best: [number, number] = [tx, ty]
    let bd = Infinity
    for (const p of pts) {
      const d = Math.hypot(p[0] - tx, p[1] - ty)
      if (d < bd) {
        bd = d
        best = p
      }
    }
    return { id: i + 1, x: best[0], y: best[1] }
  })
}
