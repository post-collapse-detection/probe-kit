// "Our kit" scenario: one probe in the test pile, one gateway, the phones,
// and the 500-packet field test from the test plan (field-tests/README.md).
import { makeRng, gaussian, type Rng } from '../engine/rng'
import { airtimeS, DEFAULT_LORA, type SF } from '../engine/lora'
import { meanRssi, sampleLink, newShadow, DEFAULT_RADIO, type Placement } from '../engine/radio'
import type { Scenario, RxOutcome } from '../engine/sim'
import type { Site } from '../ui/site'

export type Rubble = 'none' | 'thin' | 'thick'
export type Position = 'surface' | 'inside' | 'pole'

export interface Setup {
  rubble: Rubble
  position: Position
  distance: number // metres to the gateway
  sf: SF
}

export const RUBBLE_LABEL: Record<Rubble, string> = {
  none: 'No rubble (baseline)',
  thin: 'Thin, about 1 m',
  thick: 'Thick, about 2 m',
}

export const POSITION_LABEL: Record<Position, string> = {
  surface: 'On the surface',
  inside: 'Inside the rubble',
  pole: 'On the pole, antenna up',
}

export const KIT_PROBE_ID = 1001
export const PACKETS_PER_RUN = 500

export function placementFor(s: Setup): Placement {
  if (s.rubble === 'none') return 'open'
  if (s.position === 'pole') return 'pole'
  if (s.position === 'surface') return 'surface'
  return s.rubble === 'thin' ? 'inside-thin' : 'inside-thick'
}

export const setupKey = (s: Setup) => (s.rubble === 'none' ? `none|-|${s.distance}|${s.sf}` : `${s.rubble}|${s.position}|${s.distance}|${s.sf}`)

// A plain test yard, drawn in metres. The real site isn't chosen yet.
export function yardSite(d1: number, d2: number): Site {
  const far = Math.max(d1, d2)
  const pile: number[] = []
  const rng = makeRng(5)
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2
    const r = 3.2 + rng() * 1.4
    pile.push(+(Math.cos(a) * r * 1.3).toFixed(2), +(Math.sin(a) * r).toFixed(2))
  }
  const x0 = -30
  const x1 = far + 30
  const box = (y0: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0]
  return {
    name: 'Test yard',
    center: [28.79, 40.98], // only used to turn metres into map coordinates
    bbox: [x0, -40, x1, 40],
    source: ['Test yard layout is a placeholder until the site is chosen'],
    // the yard surface first, then the pile on top
    buildings: [
      { g: 4, r: box(-35, 35) },
      { g: 1, r: pile },
    ],
    roads: [{ k: 1, r: [x0, -45, x1, -45] }],
    water: [],
    labels: [
      { t: 'Test pile', x: 0, y: 7, k: 'place' },
    ],
  }
}

export function kitScenario(s: Setup, seed = 11): Scenario {
  return {
    seed,
    sf: s.sf,
    probes: [{ id: KIT_PROBE_ID, x: 0.4, y: 0.2, placement: placementFor(s) }],
    gateways: [{ id: 1, x: s.distance, y: 0 }],
    // the solenoid tapper sits in the void next to the probe
    survivors: [{ x: 1.4, y: 0.8, conscious: true }],
  }
}

export interface TestPacket {
  n: number
  t: number
  probeId: number
  rx: { gw: number; rssi: number; snr: number; outcome: RxOutcome }[]
}

export interface TestResult {
  setup: Setup
  sent: number
  received: number
  meanRssi: number | null
  meanSnr: number | null
}

// One field-test run: the probe sends numbered packets as fast as the
// 10% duty cycle allows (at least 2 s apart); the gateway logs what arrives.
export class FieldTest {
  t = 0
  sent = 0
  received = 0
  private sumRssi = 0
  private sumSnr = 0
  private next = 0
  readonly log: TestPacket[] = []
  readonly interval: number
  private rng: Rng
  private mean: number
  private shadow: number

  constructor(
    readonly setup: Setup,
    seed: number,
  ) {
    this.rng = makeRng(seed)
    const air = airtimeS(24, { ...DEFAULT_LORA, sf: setup.sf })
    this.interval = Math.max(2, Math.ceil((air / 0.1) * 10) / 10 + 0.1)
    this.mean = meanRssi(setup.distance, placementFor(setup), DEFAULT_RADIO)
    // one fixed shadowing value per run, like one physical spot
    this.shadow = newShadow(this.rng) * 0.5 + gaussian(this.rng, 0, 1)
  }

  get done() {
    return this.sent >= PACKETS_PER_RUN
  }

  advance(seconds: number) {
    const end = this.t + seconds
    while (!this.done && this.next <= end) {
      const s = sampleLink(this.mean, this.shadow, this.setup.sf, this.rng)
      this.sent++
      if (s.ok) {
        this.received++
        this.sumRssi += s.rssi
        this.sumSnr += s.snr
      }
      this.log.push({ n: this.sent, t: this.next, probeId: KIT_PROBE_ID, rx: [{ gw: 1, rssi: s.rssi, snr: s.snr, outcome: s.ok ? 'ok' : 'weak' }] })
      if (this.log.length > 60) this.log.shift()
      this.next += this.interval
    }
    this.t = end
  }

  result(): TestResult {
    return {
      setup: this.setup,
      sent: this.sent,
      received: this.received,
      meanRssi: this.received ? this.sumRssi / this.received : null,
      meanSnr: this.received ? this.sumSnr / this.received : null,
    }
  }
}

export function resultsCsv(rows: TestResult[]): string {
  const head = 'rubble,position,distance_m,sf,sent,received,pdr_pct,mean_rssi_dbm,mean_snr_db'
  const lines = rows.map((r) =>
    [
      r.setup.rubble,
      r.setup.rubble === 'none' ? '' : r.setup.position,
      r.setup.distance,
      r.setup.sf,
      r.sent,
      r.received,
      ((100 * r.received) / Math.max(1, r.sent)).toFixed(1),
      r.meanRssi?.toFixed(1) ?? '',
      r.meanSnr?.toFixed(1) ?? '',
    ].join(','),
  )
  return [head, ...lines].join('\n') + '\n'
}
