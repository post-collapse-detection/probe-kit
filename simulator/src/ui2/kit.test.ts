import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { FieldTest, placementFor, setupKey, resultsCsv, kitScenario, yardSite, PACKETS_PER_RUN, type Setup } from './kit'
import { Simulation } from '../engine/sim'
import { decode, isSimulated } from '../engine/format'
import { buildScenario, DEFAULT_OPTIONS } from '../ui/scenario'
import { pointInRing, Grade, type Site } from '../ui/site'

const base: Setup = { rubble: 'thick', position: 'inside', distance: 50, sf: 7 }

describe('kit setup', () => {
  it('maps each setup to the right placement', () => {
    expect(placementFor({ ...base, rubble: 'none' })).toBe('open')
    expect(placementFor({ ...base, position: 'pole' })).toBe('pole')
    expect(placementFor({ ...base, position: 'surface' })).toBe('surface')
    expect(placementFor({ ...base, rubble: 'thin' })).toBe('inside-thin')
    expect(placementFor(base)).toBe('inside-thick')
  })

  it('baseline runs ignore the probe position in their key', () => {
    expect(setupKey({ ...base, rubble: 'none', position: 'pole' })).toBe(setupKey({ ...base, rubble: 'none', position: 'surface' }))
    expect(setupKey(base)).not.toBe(setupKey({ ...base, position: 'pole' }))
  })

  it('yard site has the pile, the yard and sane bounds', () => {
    const s = yardSite(50, 200)
    expect(s.buildings.some((b) => b.g === Grade.DESTROYED)).toBe(true)
    expect(s.bbox[2]).toBeGreaterThan(200)
  })
})

describe('field test', () => {
  it('sends exactly 500 packets and stops', () => {
    const t = new FieldTest(base, 1)
    t.advance(100000)
    expect(t.sent).toBe(PACKETS_PER_RUN)
    expect(t.done).toBe(true)
    t.advance(1000)
    expect(t.sent).toBe(PACKETS_PER_RUN)
  })

  it('keeps every run under the 10% duty cycle', () => {
    for (const sf of [7, 10] as const) {
      const t = new FieldTest({ ...base, sf }, 2)
      // airtime per packet / gap between packets
      const air = sf === 7 ? 0.0617 : 0.3707
      expect(air / t.interval).toBeLessThanOrEqual(0.1)
    }
  })

  it('more rubble and more distance never help on average', () => {
    const pdr = (s: Setup) => {
      let sum = 0
      for (let seed = 0; seed < 8; seed++) {
        const t = new FieldTest(s, seed)
        t.advance(1e6)
        sum += t.received / t.sent
      }
      return sum / 8
    }
    const far = { ...base, distance: 600, sf: 7 as const }
    expect(pdr({ ...far, rubble: 'none' })).toBeGreaterThanOrEqual(pdr({ ...far, rubble: 'thick', position: 'inside' }))
    expect(pdr({ ...far, position: 'pole' })).toBeGreaterThanOrEqual(pdr({ ...far, position: 'inside' }))
    expect(pdr({ ...far, sf: 10 })).toBeGreaterThanOrEqual(pdr(far))
  })

  it('results CSV has a header and one row per run', () => {
    const t = new FieldTest(base, 3)
    t.advance(1e6)
    const csv = resultsCsv([t.result(), t.result()]).trim().split('\n')
    expect(csv).toHaveLength(3)
    expect(csv[0]).toContain('pdr_pct')
  })
})

describe('kit live run', () => {
  it('the tapper next to the probe raises an alert, and packets are marked simulated', () => {
    const sim = new Simulation(kitScenario(base))
    sim.advance(1800)
    expect(sim.alertList().length).toBe(1)
    for (const p of sim.log) {
      const d = decode(p.bytes)
      expect(d.ok && isSimulated(d.msg)).toBe(true)
    }
  })
})

describe('Antakya scenario', () => {
  const site: Site = JSON.parse(readFileSync('public/data/antakya.json', 'utf8'))

  it('places 50 probes on damaged or destroyed blocks, at least 18 m apart', () => {
    const sc = buildScenario(site, DEFAULT_OPTIONS)
    expect(sc.probes).toHaveLength(50)
    const hit = site.buildings.filter((b) => b.g === Grade.DESTROYED || b.g === Grade.DAMAGED)
    for (const p of sc.probes) expect(hit.some((b) => pointInRing(p.x, p.y, b.r))).toBe(true)
    for (const a of sc.probes) for (const b of sc.probes) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(18)
    expect(sc.gateways).toHaveLength(2)
  })

  it('same seed gives the same scenario, a new seed a different one', () => {
    const a = buildScenario(site, DEFAULT_OPTIONS)
    const b = buildScenario(site, DEFAULT_OPTIONS)
    const c = buildScenario(site, { ...DEFAULT_OPTIONS, seed: 99 })
    expect(a).toEqual(b)
    expect(c.probes[0]).not.toEqual(a.probes[0])
  })

  it('handles 1 and 200 probes and 0 survivors', () => {
    expect(buildScenario(site, { ...DEFAULT_OPTIONS, probes: 1 }).probes).toHaveLength(1)
    const big = buildScenario(site, { ...DEFAULT_OPTIONS, probes: 200 })
    expect(big.probes.length).toBeGreaterThan(50)
    const none = new Simulation(buildScenario(site, { ...DEFAULT_OPTIONS, survivors: 0 }))
    none.advance(600)
    expect(none.log.length).toBeGreaterThan(0)
  })

  it('a full simulated hour at SF12 stays inside the duty cycle', () => {
    const sim = new Simulation(buildScenario(site, { ...DEFAULT_OPTIONS, sf: 12 }))
    sim.advance(3600)
    for (const p of sim.probes) expect(sim.airtimeUsed(p.spec.id)).toBeLessThanOrEqual(360)
  })
})
