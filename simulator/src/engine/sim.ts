// Discrete-time simulation: 1 s ticks for sensing, exact times for radio.
// Probes follow the same send rules as the firmware will
// (docs/message-format.md "When the probe sends").

import { makeRng, type Rng } from './rng'
import {
  encodeReport,
  encodeHello,
  encodeAck,
  encodeConfig,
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
// the probe listens for a downlink this long after each send (like LoRaWAN RX1)
export const RX_DELAY_S = 1
// a probe within this distance of a survivor could hear them tap (sensing.ts)
export const DETECT_RANGE_M = 9
export const SILENCE_S = 300
export const EPISODE_GAP_S = 300

export interface ProbeSettings {
  reportIntervalS: number
  alertIntervalS: number
  alertThreshold: number
}
export const DEFAULT_SETTINGS: ProbeSettings = {
  reportIntervalS: REPORT_INTERVAL_S,
  alertIntervalS: ALERT_INTERVAL_S,
  alertThreshold: ALERT_THRESHOLD,
}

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

// busy = the gateway was sending a downlink and can't listen at the same time
export type RxOutcome = 'ok' | 'weak' | 'collision' | 'busy'

export interface PacketLog {
  n: number
  t: number
  probeId: number // for downlinks: the probe it was sent to
  dir: 'up' | 'down'
  kind: 'report' | 'hello' | 'ack' | 'config'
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
  settings: ProbeSettings
  configId: number
  configUntil: number
  acked: boolean // an ACK came back during the current alert
}

interface GatewayState {
  id: number
  seq: number
  budget: AirtimeBudget
  busy: { start: number; end: number }[]
}

export type AlertStatus = 'new' | 'checking' | 'closed'
export type AlertOutcome = 'found' | 'false' | 'nothing'

export interface ProbeConfigView {
  state: 'sending' | 'active'
  settings: ProbeSettings
  durationMin: number
  until: number | null // sim time, as the phone works it out
  tries: number
}

export interface RunScore {
  survivors: number
  found: number
  missed: number
  missedSilent: number // of the missed, how many can't make a sound (unconscious)
  outOfRange: number
  alerts: number
  trueAlerts: number
  falseAlerts: number
  falsePerHour: number
  timeToAlert: number[] // seconds, one per found survivor who made a sound
  within60: number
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
  status: AlertStatus
  outcome?: AlertOutcome
  closedAt?: number
  raised: number // how many times it came up (re-alerts after closing count)
  raisedAt: number
}

export interface Stats {
  sent: number
  delivered: number
  collisions: number
  weak: number
  dutyBlocked: number
  duplicates: number
  busy: number
  downSent: number
  downDelivered: number
  downHeld: number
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
  readonly gateways: GatewayState[]
  private nextNoiseChange = 0
  silenceUntil = -1
  private packetN = 0
  // phone side
  private seen = new Set<string>()
  private lastHeard = new Map<number, number>()
  private lastReport = new Map<number, Report>()
  readonly alerts = new Map<number, AlertView>()
  readonly history = new Map<number, { t: number; score: number }[]>()
  readonly configs = new Map<number, ProbeConfigView>()
  private nextConfigId = 1
  private phoneInAlert = new Map<number, boolean>()
  private clearedSinceClose = new Map<number, boolean>()
  private lastAlertAt = new Map<number, number>()
  // every time an alert starts at the phone, scored against the answer key
  readonly episodes: { probeId: number; at: number; truth: boolean }[] = []
  stats: Stats = { sent: 0, delivered: 0, collisions: 0, weak: 0, dutyBlocked: 0, duplicates: 0, busy: 0, downSent: 0, downDelivered: 0, downHeld: 0 }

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
      firstSoundAt: null,
    }))
    this.gateways = scenario.gateways.map((g) => ({ id: g.id, seq: 0, budget: new AirtimeBudget(), busy: [] }))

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
        settings: { ...DEFAULT_SETTINGS },
        configId: 0,
        configUntil: Infinity,
        acked: false,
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
    // the phone knows when a timed CONFIG ends, even if the probe's HELLO is lost
    for (const [id, c] of this.configs) if (c.state === 'active' && c.until != null && t > c.until) this.configs.delete(id)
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
      if ((s.tapping || s.calling) && s.firstSoundAt == null) s.firstSoundAt = t
    }
  }

  private updateNoise(t: number) {
    if (t < this.silenceUntil) {
      this.noise.machinery = false
      this.noise.siren = false
      return
    }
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

    // a CONFIG with a time limit ran out: back to normal, and say so
    if (t >= p.configUntil) {
      p.settings = { ...DEFAULT_SETTINGS }
      p.configUntil = Infinity
      p.nextHello = t
      p.nextReport = Math.min(p.nextReport, t + p.settings.reportIntervalS)
    }

    if (t >= p.nextHello) {
      this.send(p, t, 'hello')
      p.nextHello = t + HELLO_INTERVAL_S
    }

    if (p.windows.length < WINDOW_S) return
    const score = this.computeScore(p, t)
    p.lastScore = score
    const { reportIntervalS, alertIntervalS, alertThreshold } = p.settings
    const alertNow = score >= alertThreshold

    if (alertNow && !p.inAlert) {
      p.inAlert = true
      p.acked = false
      this.send(p, t, 'report')
      p.lastAlertSend = t
      p.nextReport = t + reportIntervalS + this.jitter()
    } else if (alertNow && !p.acked && t - p.lastAlertSend >= alertIntervalS) {
      // fast repeats only until the gateway confirms it heard the alert
      this.send(p, t, 'report')
      p.lastAlertSend = t
      p.nextReport = t + reportIntervalS + this.jitter()
    } else if (t >= p.nextReport) {
      p.inAlert = alertNow
      this.send(p, t, 'report')
      p.nextReport = t + reportIntervalS + this.jitter()
    }
    if (!alertNow) {
      p.inAlert = false
      p.acked = false
    }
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
        reportIntervalS: p.settings.reportIntervalS,
        alertThreshold: p.settings.alertThreshold,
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
      alert = score !== SCORE_WARMUP && score >= p.settings.alertThreshold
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
      dir: 'up',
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
        const gs = this.gateways.find((q) => q.id === g.id)
        if (outcome === 'ok' && gs?.busy.some((b) => b.end > f.start && b.start < f.end)) outcome = 'busy'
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
      else if (f.log.rx.some((r) => r.outcome === 'busy')) this.stats.busy++
      else this.stats.weak++
      this.log.push(f.log)
      if (f.log.delivered) {
        this.phoneReceive(f.log, f.end)
        this.downlink(f)
      }
    }
    for (const g of this.gateways) {
      while (g.busy.length && g.busy[0].end < now - 10) g.busy.shift()
    }
    // keep only what can still overlap something unresolved
    const keepFrom = now - 5
    for (let i = this.inflight.length - 1; i >= 0; i--) {
      if (this.inflight[i].resolved && this.inflight[i].end < keepFrom) this.inflight.splice(i, 1)
    }
  }

  // Right after a packet, the probe listens for RX_DELAY_S. The gateway that
  // heard it best answers in that gap: a waiting CONFIG first, else an ACK for
  // an alert. Any downlink the probe gets also counts as the ACK.
  private downlink(f: Inflight) {
    const up = f.log
    if (up.kind !== 'report' && up.kind !== 'hello') return
    const pending = this.configs.get(up.probeId)
    const wantConfig = pending?.state === 'sending'
    const wantAck = up.kind === 'report' && up.alert === true
    if (!wantConfig && !wantAck) return
    const p = this.probes.find((q) => q.spec.id === up.probeId)
    if (!p) return
    const best = up.rx.filter((r) => r.outcome === 'ok').reduce((a, b) => (b.rssi > a.rssi ? b : a))
    const g = this.gateways.find((q) => q.id === best.gw)!
    const at = f.end + RX_DELAY_S
    const sf = this.scenario.sf
    const flags = this.scenario.simulated ? Flag.SIMULATED : 0
    const header = { probeId: p.spec.id, seq: g.seq, uptimeS: Math.floor(at) }
    let bytes: Uint8Array
    let kind: 'ack' | 'config'
    if (wantConfig) {
      pending!.tries++
      kind = 'config'
      bytes = encodeConfig({
        ...header,
        ...pending!.settings,
        durationMin: pending!.durationMin,
        configId: this.configIdFor(p.spec.id),
        flags,
      })
    } else {
      kind = 'ack'
      bytes = encodeAck({ ...header, ackedSeq: up.seq, gatewayId: g.id, flags })
    }
    const airtime = airtimeS(bytes.length, { ...DEFAULT_LORA, sf })
    if (!g.budget.canSend(at, airtime)) {
      this.stats.downHeld++
      return
    }
    g.budget.record(at, airtime)
    g.busy.push({ start: at, end: at + airtime })
    g.seq = (g.seq + 1) & 0xffff
    this.stats.downSent++
    // same path back, fresh fading
    const l = p.link.get(g.id)!
    const s = sampleLink(l.mean, l.shadow, sf, this.rng, this.scenario.radio ?? DEFAULT_RADIO)
    const log: PacketLog = {
      n: ++this.packetN,
      t: at,
      probeId: p.spec.id,
      dir: 'down',
      kind,
      seq: header.seq,
      bytes,
      airtime,
      rx: [{ gw: g.id, rssi: s.rssi, snr: s.snr, outcome: s.ok ? 'ok' : 'weak' }],
      delivered: s.ok,
    }
    this.log.push(log)
    if (!s.ok) return
    this.stats.downDelivered++
    this.probeReceive(p, bytes, at)
  }

  private configIdFor(probeId: number) {
    const c = this.configs.get(probeId) as (ProbeConfigView & { id?: number }) | undefined
    if (c && c.id == null) c.id = this.nextConfigId++ & 0xff
    return c?.id ?? 0
  }

  // The probe's side of a downlink.
  private probeReceive(p: ProbeState, bytes: Uint8Array, at: number) {
    const d = decode(bytes)
    if (!d.ok || d.msg.probeId !== p.spec.id) return
    if (p.inAlert) p.acked = true
    if (d.kind !== 'config') return
    const c = d.msg
    if (c.configId === p.configId && p.configUntil !== Infinity) {
      p.nextHello = Math.min(p.nextHello, Math.ceil(at) + 1) // already applied, the HELLO got lost
      return
    }
    p.configId = c.configId
    p.settings = { reportIntervalS: c.reportIntervalS, alertIntervalS: c.alertIntervalS, alertThreshold: c.alertThreshold }
    p.configUntil = c.durationMin ? Math.ceil(at) + c.durationMin * 60 : Infinity
    p.nextHello = Math.ceil(at) + 1 // confirm with a HELLO
    p.nextReport = Math.min(p.nextReport, Math.ceil(at) + c.reportIntervalS)
  }

  /** Phone asks a probe to change how often it reports. Goes out with the
   *  next downlink chance and is confirmed by the probe's HELLO. */
  requestConfig(probeId: number, settings: ProbeSettings, durationMin: number) {
    this.configs.set(probeId, { state: 'sending', settings, durationMin, until: null, tries: 0 })
  }

  startSilence(seconds = SILENCE_S) {
    const t = this.t
    this.silenceUntil = t + seconds
    this.noise.machinery = false
    this.noise.siren = false
    // rescuers call out at the start of a silence; anyone conscious answers soon
    for (const s of this.survivors) {
      if (s.conscious && !s.tapping && !s.calling) s.nextChange = Math.min(s.nextChange, t + 5 + this.rng() * 25)
    }
  }

  stopSilence() {
    this.silenceUntil = this.t
    this.nextNoiseChange = this.t
  }

  silenceLeft(): number {
    return Math.max(0, this.silenceUntil - this.t)
  }

  /** Rescuer steps on an alert. */
  setAlert(probeId: number, step: 'checking' | AlertOutcome | 'reopen') {
    const a = this.alerts.get(probeId)
    if (!a) return
    if (step === 'checking') a.status = 'checking'
    else if (step === 'reopen') {
      a.status = 'new'
      a.outcome = undefined
      a.closedAt = undefined
    } else {
      a.status = 'closed'
      a.outcome = step
      a.closedAt = this.t
      this.clearedSinceClose.set(probeId, false)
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
    if (d.kind === 'hello') {
      // a HELLO carries the probe's settings: that's how a CONFIG is confirmed
      const c = this.configs.get(m.probeId)
      if (c) {
        const h = d.msg
        const matches = h.reportIntervalS === c.settings.reportIntervalS && h.alertThreshold === c.settings.alertThreshold
        if (c.state === 'sending' && matches) {
          c.state = 'active'
          c.until = c.durationMin ? at + c.durationMin * 60 : null
          const normal = c.settings.reportIntervalS === DEFAULT_SETTINGS.reportIntervalS && c.settings.alertThreshold === DEFAULT_SETTINGS.alertThreshold
          if (normal && !c.durationMin) this.configs.delete(m.probeId) // "back to normal" done
        } else if (c.state === 'active' && !matches) this.configs.delete(m.probeId) // ran out, back to normal
      }
      return
    }
    if (d.kind !== 'report') return
    const r = d.msg
    this.lastReport.set(m.probeId, r)
    if (r.score !== SCORE_WARMUP) {
      const h = this.history.get(m.probeId) ?? []
      h.push({ t: at, score: r.score })
      if (h.length > 2000) h.shift() // a few hours, so the graph can scroll back
      this.history.set(m.probeId, h)
    }
    const alertFlag = (r.flags & Flag.ALERT) !== 0
    const wasInAlert = this.phoneInAlert.get(m.probeId) ?? false
    this.phoneInAlert.set(m.probeId, alertFlag)
    if (!alertFlag) {
      this.clearedSinceClose.set(m.probeId, true)
      return
    }
    // one alert = one stretch of alerts; it only counts as new after 5 quiet minutes
    const last = this.lastAlertAt.get(m.probeId)
    if (!wasInAlert && (last == null || at - last > EPISODE_GAP_S)) this.episodes.push({ probeId: m.probeId, at, truth: this.nearSurvivor(m.probeId) })
    this.lastAlertAt.set(m.probeId, at)
    const a = this.alerts.get(m.probeId)
    if (!a) {
      this.alerts.set(m.probeId, { probeId: m.probeId, firstAt: at, lastAt: at, score: r.score, topClass: r.topClass, status: 'new', raised: 1, raisedAt: at })
      return
    }
    a.lastAt = at
    a.score = r.score
    a.topClass = r.topClass
    // closed as false alarm / nothing heard: a fresh alert later brings it back
    if (a.status === 'closed' && a.outcome !== 'found' && this.clearedSinceClose.get(m.probeId)) {
      a.status = 'new'
      a.outcome = undefined
      a.closedAt = undefined
      a.raised++
      a.raisedAt = at
    }
  }

  private nearSurvivor(probeId: number): boolean {
    const p = this.probes.find((q) => q.spec.id === probeId)
    if (!p) return false
    return this.survivors.some((s) => Math.hypot(s.x - p.spec.x, s.y - p.spec.y) <= DETECT_RANGE_M)
  }

  /** How the run went against the answer key (only the simulator can know). */
  runScore(): RunScore {
    const near = (s: Survivor) =>
      this.probes.filter((p) => Math.hypot(s.x - p.spec.x, s.y - p.spec.y) <= DETECT_RANGE_M).map((p) => p.spec.id)
    let found = 0
    let missed = 0
    let missedSilent = 0
    let outOfRange = 0
    const timeToAlert: number[] = []
    for (const s of this.survivors) {
      const ids = near(s)
      if (!ids.length) {
        outOfRange++
        continue
      }
      const first = this.episodes.find((e) => ids.includes(e.probeId))
      if (!first) {
        missed++
        if (!s.conscious) missedSilent++
        continue
      }
      found++
      if (s.firstSoundAt != null) timeToAlert.push(Math.max(0, first.at - s.firstSoundAt))
    }
    const trueAlerts = this.episodes.filter((e) => e.truth).length
    const falseAlerts = this.episodes.length - trueAlerts
    return {
      survivors: this.survivors.length,
      found,
      missed,
      missedSilent,
      outOfRange,
      alerts: this.episodes.length,
      trueAlerts,
      falseAlerts,
      falsePerHour: this.t > 0 ? falseAlerts / (this.t / 3600) : 0,
      timeToAlert,
      within60: timeToAlert.filter((x) => x <= 60).length,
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
    const rank = (a: AlertView) => (a.status === 'closed' ? 1 : 0)
    return [...this.alerts.values()].sort((a, b) => rank(a) - rank(b) || b.raisedAt - a.raisedAt)
  }

  openAlerts(): number {
    let n = 0
    for (const a of this.alerts.values()) if (a.status !== 'closed') n++
    return n
  }

  probeSettings(probeId: number): ProbeSettings | undefined {
    return this.probes.find((q) => q.spec.id === probeId)?.settings
  }

  airtimeUsed(probeId: number): number {
    const p = this.probes.find((q) => q.spec.id === probeId)
    return p ? p.budget.used(this.t) : 0
  }
}
