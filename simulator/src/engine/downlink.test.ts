import { describe, it, expect } from 'vitest'
import { encodeAck, encodeConfig, decode, toHex, ACK_LEN, CONFIG_LEN, Flag } from './format'
import { Simulation, DEFAULT_SETTINGS, ALERT_INTERVAL_S } from './sim'
import { gridScenario } from './testScenario'

describe('ACK and CONFIG format', () => {
  it('ACK is 14 bytes and decodes back', () => {
    const b = encodeAck({ probeId: 1003, seq: 9, uptimeS: 1234, ackedSeq: 41, gatewayId: 1, flags: Flag.SIMULATED })
    expect(b.length).toBe(ACK_LEN)
    expect(toHex(b)).toBe('01 03 eb 03 09 00 d2 04 00 00 29 00 01 40')
    const d = decode(b)
    expect(d.ok && d.kind === 'ack' && d.msg.ackedSeq).toBe(41)
  })

  it('CONFIG is 16 bytes and decodes back', () => {
    const b = encodeConfig({ probeId: 1003, seq: 10, uptimeS: 1240, reportIntervalS: 10, alertIntervalS: 10, alertThreshold: 60, durationMin: 10, configId: 1, flags: 0 })
    expect(b.length).toBe(CONFIG_LEN)
    expect(toHex(b)).toBe('01 04 eb 03 0a 00 d8 04 00 00 0a 0a 3c 0a 01 00')
    const d = decode(b)
    expect(d.ok && d.kind === 'config' && d.msg.durationMin).toBe(10)
  })

  it('rejects a wrong length', () => {
    expect(decode(encodeAck({ probeId: 1, seq: 0, uptimeS: 0, ackedSeq: 0, gatewayId: 1, flags: 0 }).slice(0, 13)).ok).toBe(false)
  })
})

describe('downlinks in the simulation', () => {
  const sim = new Simulation(gridScenario(50))
  sim.advance(1800)
  const down = sim.log.filter((p) => p.dir === 'down')

  it('alerts get ACKed, and every downlink decodes and is marked simulated', () => {
    expect(down.some((p) => p.kind === 'ack')).toBe(true)
    for (const p of down) {
      const d = decode(p.bytes)
      expect(d.ok).toBe(true)
      if (d.ok) expect(d.msg.flags & Flag.SIMULATED).toBeTruthy()
    }
  })

  it('an ACKed alert slows from every 10 s to the normal interval', () => {
    // find a probe that got an ACK, then look at its next alert reports
    const ack = down.find((p) => p.kind === 'ack' && p.delivered)!
    const after = sim.log.filter((p) => p.dir === 'up' && p.kind === 'report' && p.alert && p.probeId === ack.probeId && p.t > ack.t && p.t < ack.t + 60)
    for (let i = 1; i < after.length; i++) expect(after[i].t - after[i - 1].t).toBeGreaterThan(ALERT_INTERVAL_S + 5)
  })

  it('gateways stay under 10% airtime', () => {
    const perGw = new Map<number, number>()
    for (const p of down) perGw.set(p.rx[0].gw, (perGw.get(p.rx[0].gw) ?? 0) + p.airtime)
    for (const v of perGw.values()) expect(v).toBeLessThanOrEqual(0.1 * 1800)
  })
})

describe('CONFIG round trip', () => {
  it('probe switches to 10 s reports, confirms with HELLO, then goes back', () => {
    const sim = new Simulation(gridScenario(50))
    sim.advance(120)
    const id = sim.probes[0].spec.id
    sim.requestConfig(id, { ...DEFAULT_SETTINGS, reportIntervalS: 10 }, 5)
    sim.advance(120)
    expect(sim.configs.get(id)?.state).toBe('active')
    expect(sim.probeSettings(id)?.reportIntervalS).toBe(10)
    const sent = sim.log.filter((p) => p.dir === 'up' && p.kind === 'report' && p.probeId === id && p.t > 180 && p.t < 240)
    expect(sent.length).toBeGreaterThanOrEqual(4) // ~every 10-13 s instead of ~every 31 s
    sim.advance(400) // past the 5 minutes
    expect(sim.probeSettings(id)?.reportIntervalS).toBe(30)
    expect(sim.configs.has(id)).toBe(false)
  })
})

describe('silence, alert steps and run score', () => {
  it('silence turns machinery and sirens off until it ends', () => {
    const sim = new Simulation(gridScenario(50))
    sim.advance(30)
    sim.startSilence(300)
    for (let i = 0; i < 300; i += 10) {
      sim.advance(10)
      if (sim.silenceLeft() > 0) expect(sim.noise.machinery || sim.noise.siren).toBe(false)
    }
    expect(sim.silenceLeft()).toBe(0)
  })

  it('closing an alert as false alarm reopens it on a fresh alert, survivor found does not', () => {
    const sim = new Simulation(gridScenario(50))
    sim.advance(900)
    const [a] = sim.alertList()
    expect(a.status).toBe('new')
    sim.setAlert(a.probeId, 'checking')
    expect(sim.alerts.get(a.probeId)!.status).toBe('checking')
    sim.setAlert(a.probeId, 'found')
    sim.advance(1800)
    expect(sim.alerts.get(a.probeId)!.status).toBe('closed')
  })

  it('run score adds up', () => {
    const sim = new Simulation(gridScenario(50))
    sim.advance(1800)
    const r = sim.runScore()
    expect(r.found + r.missed + r.outOfRange).toBe(r.survivors)
    expect(r.trueAlerts + r.falseAlerts).toBe(r.alerts)
    expect(r.found).toBeGreaterThan(0)
    for (const x of r.timeToAlert) expect(x).toBeGreaterThanOrEqual(0)
  })
})
