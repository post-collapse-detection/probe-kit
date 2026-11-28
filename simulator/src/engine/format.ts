// Encoder/decoder for the probe message format (docs/message-format.md, v1).
// Little-endian, no padding. Must stay byte-identical to the firmware.

export const FORMAT_VERSION = 1

export const MsgType = {
  REPORT: 0x01,
  HELLO: 0x02,
  ACK: 0x03,
  CONFIG: 0x04,
} as const

export const REPORT_LEN = 24
export const HELLO_LEN = 17
export const ACK_LEN = 14
export const CONFIG_LEN = 16

export const CLASSES = [
  'silence',
  'tapping',
  'voice',
  'falling debris',
  'machinery',
  'siren / background',
] as const
export type ClassName = (typeof CLASSES)[number]
export const CLASS_NONE = 255

export const Flag = {
  LOW_BATTERY: 1 << 0,
  MIC_FAULT: 1 << 1,
  GEO_FAULT: 1 << 2,
  CO2_FAULT: 1 << 3,
  ALERT: 1 << 4,
  TEST_MODE: 1 << 5,
  SIMULATED: 1 << 6,
} as const

export const SIM_PROBE_ID_MIN = 1000
export const SCORE_WARMUP = 255
export const CO2_NONE = 0xffff

export interface Header {
  version: number
  type: number
  probeId: number
  seq: number
  uptimeS: number
}

export interface Report extends Header {
  score: number
  topClass: number
  topConf: number
  classMask: number
  windowS: number
  tapCount: number
  vibRms: number
  co2Ppm: number
  co2Trend: number
  battery: number
  flags: number
}

export interface Hello extends Header {
  fwMajor: number
  fwMinor: number
  sensorsOk: number
  adsGain: number
  reportIntervalS: number
  alertThreshold: number
  flags: number
}

// Downlinks (gateway -> probe). In the header, probe_id is the probe it is
// for, and seq / uptime_s are the gateway's own.
export interface Ack extends Header {
  ackedSeq: number
  gatewayId: number
  flags: number
}

export interface Config extends Header {
  reportIntervalS: number
  alertIntervalS: number
  alertThreshold: number
  durationMin: number // 0 = until the probe restarts
  configId: number
  flags: number
}

function writeHeader(v: DataView, h: Header) {
  v.setUint8(0, h.version)
  v.setUint8(1, h.type)
  v.setUint16(2, h.probeId, true)
  v.setUint16(4, h.seq & 0xffff, true)
  v.setUint32(6, h.uptimeS >>> 0, true)
}

function readHeader(v: DataView): Header {
  return {
    version: v.getUint8(0),
    type: v.getUint8(1),
    probeId: v.getUint16(2, true),
    seq: v.getUint16(4, true),
    uptimeS: v.getUint32(6, true),
  }
}

const u8 = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
const u16 = (n: number) => Math.max(0, Math.min(0xffff, Math.round(n)))
const i16 = (n: number) => Math.max(-32768, Math.min(32767, Math.round(n)))

export function encodeReport(r: Omit<Report, 'version' | 'type'>): Uint8Array {
  const buf = new Uint8Array(REPORT_LEN)
  const v = new DataView(buf.buffer)
  writeHeader(v, { ...r, version: FORMAT_VERSION, type: MsgType.REPORT })
  v.setUint8(10, u8(r.score))
  v.setUint8(11, u8(r.topClass))
  v.setUint8(12, u8(r.topConf))
  v.setUint8(13, r.classMask & 0xff)
  v.setUint8(14, u8(r.windowS))
  v.setUint8(15, u8(r.tapCount))
  v.setUint16(16, u16(r.vibRms), true)
  v.setUint16(18, u16(r.co2Ppm), true)
  v.setInt16(20, i16(r.co2Trend), true)
  v.setUint8(22, u8(r.battery))
  v.setUint8(23, r.flags & 0xff)
  return buf
}

export function encodeHello(h: Omit<Hello, 'version' | 'type'>): Uint8Array {
  const buf = new Uint8Array(HELLO_LEN)
  const v = new DataView(buf.buffer)
  writeHeader(v, { ...h, version: FORMAT_VERSION, type: MsgType.HELLO })
  v.setUint8(10, u8(h.fwMajor))
  v.setUint8(11, u8(h.fwMinor))
  v.setUint8(12, h.sensorsOk & 0xff)
  v.setUint8(13, u8(h.adsGain))
  v.setUint8(14, u8(h.reportIntervalS))
  v.setUint8(15, u8(h.alertThreshold))
  v.setUint8(16, h.flags & 0xff)
  return buf
}

export function encodeAck(a: Omit<Ack, 'version' | 'type'>): Uint8Array {
  const buf = new Uint8Array(ACK_LEN)
  const v = new DataView(buf.buffer)
  writeHeader(v, { ...a, version: FORMAT_VERSION, type: MsgType.ACK })
  v.setUint16(10, a.ackedSeq & 0xffff, true)
  v.setUint8(12, u8(a.gatewayId))
  v.setUint8(13, a.flags & 0xff)
  return buf
}

export function encodeConfig(c: Omit<Config, 'version' | 'type'>): Uint8Array {
  const buf = new Uint8Array(CONFIG_LEN)
  const v = new DataView(buf.buffer)
  writeHeader(v, { ...c, version: FORMAT_VERSION, type: MsgType.CONFIG })
  v.setUint8(10, u8(c.reportIntervalS))
  v.setUint8(11, u8(c.alertIntervalS))
  v.setUint8(12, u8(c.alertThreshold))
  v.setUint8(13, u8(c.durationMin))
  v.setUint8(14, u8(c.configId))
  v.setUint8(15, c.flags & 0xff)
  return buf
}

export type Decoded =
  | { ok: true; kind: 'report'; msg: Report }
  | { ok: true; kind: 'hello'; msg: Hello }
  | { ok: true; kind: 'ack'; msg: Ack }
  | { ok: true; kind: 'config'; msg: Config }
  | { ok: false; reason: string }

// Same rules the app uses: unknown version/type or wrong length -> drop.
export function decode(bytes: Uint8Array): Decoded {
  if (bytes.length < 10) return { ok: false, reason: 'too short' }
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const h = readHeader(v)
  if (h.version !== FORMAT_VERSION) return { ok: false, reason: `unknown version ${h.version}` }

  if (h.type === MsgType.REPORT) {
    if (bytes.length !== REPORT_LEN) return { ok: false, reason: 'bad REPORT length' }
    return {
      ok: true,
      kind: 'report',
      msg: {
        ...h,
        score: v.getUint8(10),
        topClass: v.getUint8(11),
        topConf: v.getUint8(12),
        classMask: v.getUint8(13),
        windowS: v.getUint8(14),
        tapCount: v.getUint8(15),
        vibRms: v.getUint16(16, true),
        co2Ppm: v.getUint16(18, true),
        co2Trend: v.getInt16(20, true),
        battery: v.getUint8(22),
        flags: v.getUint8(23),
      },
    }
  }
  if (h.type === MsgType.HELLO) {
    if (bytes.length !== HELLO_LEN) return { ok: false, reason: 'bad HELLO length' }
    return {
      ok: true,
      kind: 'hello',
      msg: {
        ...h,
        fwMajor: v.getUint8(10),
        fwMinor: v.getUint8(11),
        sensorsOk: v.getUint8(12),
        adsGain: v.getUint8(13),
        reportIntervalS: v.getUint8(14),
        alertThreshold: v.getUint8(15),
        flags: v.getUint8(16),
      },
    }
  }
  if (h.type === MsgType.ACK) {
    if (bytes.length !== ACK_LEN) return { ok: false, reason: 'bad ACK length' }
    return { ok: true, kind: 'ack', msg: { ...h, ackedSeq: v.getUint16(10, true), gatewayId: v.getUint8(12), flags: v.getUint8(13) } }
  }
  if (h.type === MsgType.CONFIG) {
    if (bytes.length !== CONFIG_LEN) return { ok: false, reason: 'bad CONFIG length' }
    return {
      ok: true,
      kind: 'config',
      msg: {
        ...h,
        reportIntervalS: v.getUint8(10),
        alertIntervalS: v.getUint8(11),
        alertThreshold: v.getUint8(12),
        durationMin: v.getUint8(13),
        configId: v.getUint8(14),
        flags: v.getUint8(15),
      },
    }
  }
  return { ok: false, reason: `unknown type ${h.type}` }
}

// The app treats a message as simulated if either marker is present (FR-08).
export function isSimulated(h: Header & { flags: number }): boolean {
  return (h.flags & Flag.SIMULATED) !== 0 || h.probeId >= SIM_PROBE_ID_MIN
}

export const toHex = (b: Uint8Array) =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ')

export const fromHex = (s: string) =>
  new Uint8Array(s.trim().split(/\s+/).map((x) => parseInt(x, 16)))
