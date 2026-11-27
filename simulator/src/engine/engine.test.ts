import { describe, it, expect } from 'vitest'
import {
  encodeReport,
  encodeHello,
  decode,
  fromHex,
  toHex,
  isSimulated,
  Flag,
  SIM_PROBE_ID_MIN,
} from './format'
import { airtimeS, DEFAULT_LORA } from './lora'
import { AirtimeBudget } from './airtime'
import { confidenceScore } from './score'
import { Simulation } from './sim'
import { gridScenario } from './testScenario'
import { packetsToCsv, CSV_HEADER } from './csv'

// examples copied from docs/message-format.md
const DOC_REPORT = '01 01 03 00 12 04 36 15 00 00 4e 01 5b 06 0a 06 9c 01 2c 03 23 00 40 10'
const DOC_HELLO = '01 02 03 00 00 00 0c 00 00 00 01 00 07 01 1e 3c 00'

describe('T-01 message format matches the doc', () => {
  it('encodes the example REPORT byte for byte', () => {
    const bytes = encodeReport({
      probeId: 3,
      seq: 1042,
      uptimeS: 5430,
      score: 78,
      topClass: 1,
      topConf: 91,
      classMask: 0b110,
      windowS: 10,
      tapCount: 6,
      vibRms: 412,
      co2Ppm: 812,
      co2Trend: 35,
      battery: 64,
      flags: Flag.ALERT,
    })
    expect(toHex(bytes)).toBe(DOC_REPORT)
  })

  it('encodes the example HELLO byte for byte', () => {
    const bytes = encodeHello({
      probeId: 3,
      seq: 0,
      uptimeS: 12,
      fwMajor: 1,
      fwMinor: 0,
      sensorsOk: 0b111,
      adsGain: 1,
      reportIntervalS: 30,
      alertThreshold: 60,
      flags: 0,
    })
    expect(toHex(bytes)).toBe(DOC_HELLO)
  })

  it('decodes the doc example and rejects bad packets', () => {
    const d = decode(fromHex(DOC_REPORT))
    expect(d.ok && d.kind === 'report' && d.msg.score).toBe(78)
    expect(decode(fromHex('02 01 03 00')).ok).toBe(false) // too short
    const wrongVersion = fromHex(DOC_REPORT)
    wrongVersion[0] = 9
    expect(decode(wrongVersion).ok).toBe(false)
    expect(decode(fromHex(DOC_REPORT).slice(0, 20)).ok).toBe(false)
  })
})

describe('score', () => {
  it('matches the worked cases in the doc', () => {
    expect(confidenceScore(0.9, 0, 0)).toBe(90)
    expect(confidenceScore(0.6, 0.7, 0)).toBe(74)
    expect(confidenceScore(0, 1, 0)).toBe(50)
    expect(confidenceScore(0, 0, 1)).toBe(30)
  })
})

describe('airtime', () => {
  it('matches the table in the doc', () => {
    expect(airtimeS(24, { ...DEFAULT_LORA, sf: 7 }) * 1000).toBeCloseTo(61.7, 0)
    expect(airtimeS(24, { ...DEFAULT_LORA, sf: 10 }) * 1000).toBeCloseTo(370.7, 0)
  })
})

describe('T-06 airtime counter', () => {
  it('blocks a send that would go over 360 s in an hour', () => {
    const b = new AirtimeBudget()
    b.record(0, 359.9)
    expect(b.canSend(1000, 0.05)).toBe(true)
    expect(b.canSend(1000, 0.2)).toBe(false)
    // an hour later the old airtime has rolled out
    expect(b.canSend(3700, 1)).toBe(true)
  })
})

describe('simulation, 50 probes', () => {
  const sim = new Simulation(gridScenario(50))
  sim.advance(600) // 10 simulated minutes

  it('T-03 every simulated packet is marked', () => {
    expect(sim.log.length).toBeGreaterThan(500)
    for (const p of sim.log) {
      const d = decode(p.bytes)
      expect(d.ok).toBe(true)
      if (d.ok) {
        expect(d.msg.flags & Flag.SIMULATED).toBeTruthy()
        expect(d.msg.probeId).toBeGreaterThanOrEqual(SIM_PROBE_ID_MIN)
        expect(isSimulated(d.msg)).toBe(true)
      }
    }
  })

  it('T-04 every generated packet decodes with the shared decoder', () => {
    const bad = sim.log.filter((p) => !decode(p.bytes).ok)
    expect(bad).toHaveLength(0)
  })

  it('T-05 CSV has one row per packet with the needed columns', () => {
    const csv = packetsToCsv(sim.log).trim().split('\n')
    expect(csv[0]).toBe(CSV_HEADER.join(','))
    expect(csv.length - 1).toBe(sim.log.length)
    for (const col of ['time_s', 'probe_id', 'delivered', 'best_rssi_dbm']) expect(CSV_HEADER).toContain(col)
  })

  it('no probe goes over the 10% duty cycle', () => {
    for (const p of sim.probes) expect(sim.airtimeUsed(p.spec.id)).toBeLessThanOrEqual(360)
  })

  it('raises an alert near a conscious survivor', () => {
    expect(sim.alertList().length).toBeGreaterThan(0)
  })

  it('is repeatable with the same seed', () => {
    const again = new Simulation(gridScenario(50))
    again.advance(600)
    expect(again.log.map((p) => toHex(p.bytes))).toEqual(sim.log.map((p) => toHex(p.bytes)))
  })
})

describe('collisions', () => {
  it('loss rate is in the range pure ALOHA predicts', () => {
    // 50 probes at SF10 sending ~ every 30 s: offered load G ~ 0.6 per gateway
    const sim = new Simulation(gridScenario(50, 11))
    sim.advance(1800)
    const collided = sim.log.filter((p) => p.rx.every((r) => r.outcome !== 'ok') && p.rx.some((r) => r.outcome === 'collision'))
    const share = collided.length / sim.log.length
    expect(share).toBeGreaterThan(0.05)
    expect(share).toBeLessThan(0.8)
  })
})
