// Discrete-time simulation: 1 s ticks for sensing, exact times for radio.
// Probes follow the same send rules as the firmware will
// (docs/message-format.md "When the probe sends").

import { makeRng, type Rng } from './rng'
import {
  encodeReport,
  encodeHello,
  decode,
  Flag,
  SCORE_WARMUP,
  CLASS_NONE,
  type Report,
} from './format'
import { airtimeS, DEFAULT_LORA, type SF } from './lora'
import { AirtimeBudget } from './airtime'
import { confidenceScore, co2Evidence, ALERT_THRESHOLD } from './score'
import { meanRssi, sampleLink, newShadow, DEFAULT_RADIO, type Placement, type RadioConfig } from './radio'
import {
  senseWindow,
  co2Rise,
  C_TAP,
  C_VOICE,
  type Survivor,
  type SiteNoise,
  type WindowResult,
} from './sensing'

export const REPORT_INTERVAL_S = 30
export const ALERT_INTERVAL_S = 10
export const HELLO_INTERVAL_S = 600
export const WINDOW_S = 10
export const SILENT_AFTER_S = 90
const CAPTURE_DB = 6

export interface ProbeSpec {
  id: number
  x: number
  y: number
  placement: Placement
}

export interface GatewaySpec {
  id: number
  x: number
  y: number
}

export interface SurvivorSpec {
  x: number
  y: number
  conscious: boolean
}

export interface Scenario {
  seed: number
  sf: SF
  probes: ProbeSpec[]
  gateways: GatewaySpec[]
  survivors: SurvivorSpec[]
  radio?: RadioConfig
  simulated?: boolean // true for anything this tool produces
}

export type RxOutcome = 'ok' | 'weak' | 'collision'

export interface PacketLog {
  n: number
  t: number
  probeId: number
  kind: 'report' | 'hello'
  seq: number
  bytes: Uint8Array
  airtime: number
  score?: number
  alert?: boolean
  rx: { gw: number; rssi: number; snr: number; outcome: RxOutcome }[]
  delivered: boolean
}

interface Inflight {
  log: PacketLog
  start: number
  end: number
  rssiByGw: Map<number, { rssi: number; snr: number; strongEnough: boolean }>
  resolved: boolean
}

interface ProbeState {
  spec: ProbeSpec
  seq: number
  bootedAt: number
  windows: WindowResult[]
  co2Log: { t: number; ppm: number }[]
  nextReport: number
  nextHello: number
  lastAlertSend: number
  inAlert: boolean
  budget: AirtimeBudget
  link: Map<number, { mean: number; shadow: number }>
  lastScore: number
  dutyBlocked: number
}

export interface ProbeView {
  id: number
  x: number
  y: number
  placement: Placement
  score: number
  inAlert: boolean
  battery: number
  lastHeardAt: number | null // as seen by the phone
  silent: boolean
  topClass: number
}

export interface AlertView {
  probeId: number
  firstAt: number
  lastAt: number
  score: number
  topClass: number
}

export interface Stats {
  sent: number
  delivered: number
  collisions: number
  weak: number
  dutyBlocked: number
  duplicates: number
}

export class Simulation {
  t = 0
  readonly rng: Rng
  readonly scenario: Scenario
  readonly survivors: Survivor[]
  readonly log: PacketLog[] = []
  readonly inflight: Inflight[] = []
  readonly probes: ProbeState[]
  readonly noise: SiteNoise = { machinery: false, siren: false }
  private nextNoiseChange = 0
  private packetN = 0
  // phone side
  private seen = new Set<string>()
  private lastHeard = new Map<number, number>()
  private lastReport = new Map<number, Report>()
  readonly alerts = new Map<number, AlertView>()
  stats: Stats = { sent: 0, delivered: 0, collisions: 0, weak: 0, dutyBlocked: 0, duplicates: 0 }

  constructor(scenario: Scenario) {
    this.scenario = { simulated: true, ...scenario }
    this.rng = makeRng(scenario.seed)
    const rng = this.rng
    const radio = scenario.radio ?? DEFAULT_RADIO

    this.survivors = scenario.survivors.map((s, i) => ({
      id: i + 1,
      x: s.x,
      y: s.y,
      conscious: s.conscious,
      tapping: false,
      calling: false,
      nextChange: rng() * 120,
    }))

    this.probes = scenario.probes.map((spec) => {
      const boot = Math.floor(rng() * 20) // probes are switched on a few seconds apart
      const link = new Map<number, { mean: number; shadow: number }>()
      for (const g of scenario.gateways) {
        const d = Math.hypot(g.x - spec.x, g.y - spec.y)
        link.set(g.id, { mean: meanRssi(d, spec.placement, radio), shadow: newShadow(rng, radio) })
      }
      return {
        spec,
        seq: 0,
        bootedAt: boot,
        windows: [],
        co2Log: [],
        nextReport: boot + WINDOW_S + REPORT_INTERVAL_S * rng(),
        nextHello: boot,
        lastAlertSend: -Infinity,
        inAlert: false,
        budget: new AirtimeBudget(),
        link,
        lastScore: SCORE_WARMUP,
        dutyBlocked: 0,
      }
    })
  }

  /** Advance by whole seconds. */
  advance(seconds: number) {
    for (let i = 0; i < seconds; i++) this.tick()
  }

  private tick() {
    const t = this.t
    this.updateSurvivors(t)
    this.updateNoise(t)
    for (const p of this.probes) this.probeTick(p, t)
    this.resolveRadio(t)
    this.t = t + 1
  }

  private updateSurvivors(t: number) {
    for (const s of this.survivors) {
      if (!s.conscious || t < s.nextChange) continue
      const rng = this.rng
      if (s.tapping || s.calling) {
        s.tapping = false
        s.calling = false
        s.nextChange = t + 40 + rng() * 200 // rest
      } else if (rng() < 0.7) {
        s.tapping = true
        s.nextChange = t + 8 + rng() * 18
      } else {
        s.calling = true
        s.nextChange = t + 3 + rng() * 6
      }
    }
  }

  private updateNoise(t: number) {
    if (t < this.nextNoiseChange) return
    const rng = this.rng
    this.noise.machinery = rng() < 0.3
    this.noise.siren = !this.noise.machinery && rng() < 0.1
    this.nextNoiseChange = t + 60 + rng() * 240
  }

  private probeTick(p: ProbeState, t: number) {
    if (t < p.bootedAt) return
    const { x, y } = p.spec
    const up = t - p.bootedAt

    p.windows.push(senseWindow(x, y, this.survivors, this.noise, this.rng))
    if (p.windows.length > WINDOW_S) p.windows.shift()

    if (up % 30 === 0) {
      const ppm = 420 + co2Rise(x, y, this.survivors, up / 60) + (this.rng() - 0.5) * 16
      p.co2Log.push({ t, ppm })
      if (p.co2Log.length > 25) p.co2Log.shift()
    }

    if (t >= p.nextHello) {
      this.send(p, t, 'hello')
      p.nextHello = t + HELLO_INTERVAL_S
    }

    if (p.windows.length < WINDOW_S) return
    const score = this.computeScore(p, t)
    p.lastScore = score
    const alertNow = score >= ALERT_THRESHOLD

    if (alertNow && !p.inAlert) {
      p.inAlert = true
      this.send(p, t, 'report')
      p.lastAlertSend = t
      p.nextReport = t + REPORT_INTERVAL_S + this.jitter()
    } else if (alertNow && t - p.lastAlertSend >= ALERT_INTERVAL_S) {
      this.send(p, t, 'report')
      p.lastAlertSend = t
      p.nextReport = t + REPORT_INTERVAL_S + this.jitter()
    } else if (t >= p.nextReport) {
      p.inAlert = alertNow
      this.send(p, t, 'report')
      p.nextReport = t + REPORT_INTERVAL_S + this.jitter()
    }
    if (!alertNow) p.inAlert = false
  }

  private jitter() {
    return Math.round(this.rng() * 3)
  }

  private co2Trend(p: ProbeState, t: number): { ppm: number; trend: number } {
    const last = p.co2Log[p.co2Log.length - 1]
    if (!last) return { ppm: 0xffff, trend: 0 }
    const past = p.co2Log.find((c) => c.t >= t - 600) ?? p.co2Log[0]
    return { ppm: last.ppm, trend: last.ppm - past.ppm }
  }

  private computeScore(p: ProbeState, t: number): number {
    const w = p.windows
    let s = 0
    let human = 0
    let tapGeo = 0
    let strayGeo = 0
    for (const r of w) {
      const isHuman = r.predicted === C_TAP || r.predicted === C_VOICE
      if (isHuman) {
        s += r.conf
        human++
      }
      // an impulse together with a tapping window is the pattern we care about
      if (r.geoImpulse && r.predicted === C_TAP) tapGeo++
      else if (r.geoImpulse) strayGeo++
    }
    s /= w.length
    // one odd window is noise; two or more in ten is worth reporting
    s = human >= 2 ? Math.min(1, s * 2) : s * 0.3
    const v = Math.min(1, ((tapGeo + 0.3 * strayGeo) / w.length) * 3)
    const c = co2Evidence(this.co2Trend(p, t).trend)
    return confidenceScore(s, v, c)
  }

  private battery(p: ProbeState, t: number) {
    // linear drain over ~16 h of listening; good enough for the display
    return Math.max(0, 100 - ((t - p.bootedAt) / (16 * 3600)) * 100)
  }

  private send(p: ProbeState, t: number, kind: 'report' | 'hello') {
    const sf = this.scenario.sf
    const flags0 = this.scenario.simulated ? Flag.SIMULATED : 0
    const battery = this.battery(p, t)
    const up = t - p.bootedAt
    let bytes: Uint8Array
    let score: number | undefined
    let alert: boolean | undefined

    if (kind === 'hello') {
      bytes = encodeHello({
        probeId: p.spec.id,
        seq: p.seq,
        uptimeS: up,
        fwMajor: 1,
        fwMinor: 0,
        sensorsOk: 0b111,
        adsGain: 1,
        reportIntervalS: REPORT_INTERVAL_S,
        alertThreshold: ALERT_THRESHOLD,
        flags: flags0,
      })
    } else {
      const counts = new Array(6).fill(0)
      let mask = 0
      let taps = 0
      for (const r of p.windows) {
        counts[r.predicted]++
        mask |= 1 << r.predicted
        if (r.predicted === C_TAP) taps++
      }
      // silence wins most windows; report the loudest real class instead
      let top = CLASS_NONE
      let best = 0
      counts.forEach((c, i) => {
        if (i !== 0 && c > best) {
          best = c
          top = i
        }
      })
      if (top === CLASS_NONE && counts[0] > 0) top = 0
      const topConfs = p.windows.filter((r) => r.predicted === top).map((r) => r.conf)
      const topConf = topConfs.length ? (100 * topConfs.reduce((a, b) => a + b, 0)) / topConfs.length : 0
      const geoN = p.windows.filter((r) => r.geoImpulse).length
      const { ppm, trend } = this.co2Trend(p, t)
      score = p.lastScore
      alert = score !== SCORE_WARMUP && score >= ALERT_THRESHOLD
      let flags = flags0
      if (alert) flags |= Flag.ALERT
      if (battery < 15) flags |= Flag.LOW_BATTERY
      bytes = encodeReport({
        probeId: p.spec.id,
        seq: p.seq,
        uptimeS: up,
        score,
        topClass: top,
        topConf,
        classMask: mask,
        windowS: WINDOW_S,
        tapCount: taps,
        vibRms: 40 + geoN * 55 + this.rng() * 20,
        co2Ppm: ppm,
        co2Trend: trend,
        battery,
        flags,
      })
    }

    const airtime = airtimeS(bytes.length, { ...DEFAULT_LORA, sf })
    if (!p.budget.canSend(t, airtime)) {
      p.dutyBlocked++
      this.stats.dutyBlocked++
      return
    }
    p.budget.record(t, airtime)
    p.seq = (p.seq + 1) & 0xffff

    const start = t + this.rng() * 0.9
    const log: PacketLog = {
      n: ++this.packetN,
      t: start,
      probeId: p.spec.id,
      kind,
      seq: (p.seq - 1) & 0xffff,
      bytes,
      airtime,
      score,
      alert,
      rx: [],
      delivered: false,
    }
    const rssiByGw = new Map<number, { rssi: number; snr: number; strongEnough: boolean }>()
    for (const g of this.scenario.gateways) {
      const l = p.link.get(g.id)!
      const s = sampleLink(l.mean, l.shadow, sf, this.rng, this.scenario.radio ?? DEFAULT_RADIO)
      rssiByGw.set(g.id, { rssi: s.rssi, snr: s.snr, strongEnough: s.ok })
    }
    this.inflight.push({ log, start, end: start + airtime, rssiByGw, resolved: false })
    this.stats.sent++
  }

  // A packet is resolved once its airtime has fully passed, so every packet
  // that could overlap it is already known.
  private resolveRadio(now: number) {
    for (const f of this.inflight) {
      if (f.resolved || f.end + 1 > now) continue
      for (const g of this.scenario.gateways) {
        const me = f.rssiByGw.get(g.id)!
        let outcome: RxOutcome = me.strongEnough ? 'ok' : 'weak'
        if (outcome === 'ok') {
          for (const o of this.inflight) {
            if (o === f || o.end <= f.start || o.start >= f.end) continue
            const other = o.rssiByGw.get(g.id)!
            // capture effect: the stronger packet survives if it is clearly stronger
            if (me.rssi < other.rssi + CAPTURE_DB) {
              outcome = 'collision'
              break
            }
          }
        }
        f.log.rx.push({ gw: g.id, rssi: me.rssi, snr: me.snr, outcome })
      }
      f.resolved = true
      f.log.delivered = f.log.rx.some((r) => r.outcome === 'ok')
      if (f.log.delivered) this.stats.delivered++
      else if (f.log.rx.some((r) => r.outcome === 'collision')) this.stats.collisions++
      else this.stats.weak++
      this.log.push(f.log)
      if (f.log.delivered) this.phoneReceive(f.log, f.end)
    }
    // keep only what can still overlap something unresolved
    const keepFrom = now - 5
    for (let i = this.inflight.length - 1; i >= 0; i--) {
      if (this.inflight[i].resolved && this.inflight[i].end < keepFrom) this.inflight.splice(i, 1)
    }
  }

  // What the phone app does with a forwarded packet: decode, dedup, alert.
  private phoneReceive(log: PacketLog, at: number) {
    const d = decode(log.bytes)
    if (!d.ok) return
    const m = d.msg
    const key = `${m.probeId}:${m.uptimeS}:${m.seq}`
    if (this.seen.has(key)) {
      this.stats.duplicates++
      return
    }
    this.seen.add(key)
    this.lastHeard.set(m.probeId, at)
    if (d.kind !== 'report') return
    this.lastReport.set(m.probeId, d.msg)
    if (d.msg.flags & Flag.ALERT) {
      const a = this.alerts.get(m.probeId)
      if (a) {
        a.lastAt = at
        a.score = d.msg.score
        a.topClass = d.msg.topClass
      } else {
        this.alerts.set(m.probeId, { probeId: m.probeId, firstAt: at, lastAt: at, score: d.msg.score, topClass: d.msg.topClass })
      }
    }
  }

  probeViews(): ProbeView[] {
    return this.probes.map((p) => {
      const heard = this.lastHeard.get(p.spec.id) ?? null
      const rep = this.lastReport.get(p.spec.id)
      return {
        id: p.spec.id,
        x: p.spec.x,
        y: p.spec.y,
        placement: p.spec.placement,
        score: rep ? rep.score : SCORE_WARMUP,
        inAlert: rep ? (rep.flags & Flag.ALERT) !== 0 : false,
        battery: rep ? rep.battery : 100,
        lastHeardAt: heard,
        silent: this.t > 120 && (heard === null || this.t - heard > SILENT_AFTER_S),
        topClass: rep ? rep.topClass : CLASS_NONE,
      }
    })
  }

  /** Time from a survivor first being audible to the first alert near them is
   *  what QR-02 measures on the bench; here we just expose alerts. */
  alertList(): AlertView[] {
    return [...this.alerts.values()].sort((a, b) => b.lastAt - a.lastAt)
  }

  airtimeUsed(probeId: number): number {
    const p = this.probes.find((q) => q.spec.id === probeId)
    return p ? p.budget.used(this.t) : 0
  }
}
