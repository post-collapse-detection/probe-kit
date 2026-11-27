// LoRa timing and link budget numbers.
// Airtime: Semtech SX1262 datasheet / AN1200.13 formula.

export type SF = 7 | 8 | 9 | 10 | 11 | 12

export interface LoraParams {
  sf: SF
  bwHz: number // 125 kHz
  cr: number // 1 = 4/5
  preamble: number
  explicitHeader: boolean
  crc: boolean
}

export const DEFAULT_LORA: LoraParams = {
  sf: 10,
  bwHz: 125_000,
  cr: 1,
  preamble: 8,
  explicitHeader: true,
  crc: true,
}

export function airtimeS(payloadBytes: number, p: LoraParams = DEFAULT_LORA): number {
  const ts = 2 ** p.sf / p.bwHz
  const de = p.sf >= 11 && p.bwHz === 125_000 ? 1 : 0
  const ih = p.explicitHeader ? 0 : 1
  const crc = p.crc ? 1 : 0
  const num = 8 * payloadBytes - 4 * p.sf + 28 + 16 * crc - 20 * ih
  const nPayload = 8 + Math.max(Math.ceil(num / (4 * (p.sf - 2 * de))) * (p.cr + 4), 0)
  return (p.preamble + 4.25) * ts + nPayload * ts
}

// Demodulation floor per SF (SNR in dB the receiver still decodes at, SX126x).
export const REQUIRED_SNR: Record<SF, number> = {
  7: -7.5,
  8: -10,
  9: -12.5,
  10: -15,
  11: -17.5,
  12: -20,
}

// Thermal noise in 125 kHz plus a 6 dB receiver noise figure.
export function noiseFloorDbm(bwHz = 125_000, nfDb = 6): number {
  return -174 + 10 * Math.log10(bwHz) + nfDb
}

// Band 869.40-869.65 MHz (BTK): 500 mW e.r.p., 10% duty cycle.
export const BAND = {
  freqMhz: 869.525,
  maxErpDbm: 27, // 500 mW e.r.p.
  dutyCycle: 0.1,
} as const
