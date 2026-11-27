// Map-free scenario for tests: probes on a grid, survivors in a few spots.
import { makeRng } from './rng'
import type { Scenario, ProbeSpec } from './sim'
import type { Placement } from './radio'
import { SIM_PROBE_ID_MIN } from './format'

export function gridScenario(nProbes = 50, seed = 7): Scenario {
  const rng = makeRng(seed)
  const cols = Math.ceil(Math.sqrt(nProbes))
  const placements: Placement[] = ['surface', 'inside-thin', 'inside-thick', 'pole']
  const probes: ProbeSpec[] = []
  for (let i = 0; i < nProbes; i++) {
    probes.push({
      id: SIM_PROBE_ID_MIN + i,
      x: (i % cols) * 25 + rng() * 6,
      y: Math.floor(i / cols) * 25 + rng() * 6,
      placement: placements[i % placements.length],
    })
  }
  const span = cols * 25
  return {
    seed,
    sf: 10,
    probes,
    gateways: [
      { id: 1, x: span * 0.25, y: span * 0.5 },
      { id: 2, x: span * 0.75, y: span * 0.5 },
    ],
    survivors: [
      { x: probes[3].x + 2, y: probes[3].y + 1, conscious: true },
      { x: probes[17].x - 1, y: probes[17].y + 2, conscious: true },
      { x: probes[30].x + 1, y: probes[30].y, conscious: false },
    ],
  }
}
