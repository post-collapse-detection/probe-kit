// Link model probe -> gateway.
// Log-distance path loss + extra loss for where the probe sits + shadowing.
// The rubble numbers are placeholders until Mohammed's field tests (T-09)
// give us real values; everything else comes from datasheets/standard models.

import { gaussian, type Rng } from './rng'
import { noiseFloorDbm, REQUIRED_SNR, BAND, type SF } from './lora'

// 'open' = no rubble at all (the baseline runs of the field test)
export type Placement = 'open' | 'surface' | 'inside-thin' | 'inside-thick' | 'pole'

export interface RadioConfig {
  txPowerDbm: number
  antennaGainDbi: number
  pathLossExp: number // n, ~2.7-3.3 in a dense urban/debris area
  shadowSdDb: number // per-link, fixed for the run
  fadingSdDb: number // per-packet
  placementLossDb: Record<Placement, number>
}

export const DEFAULT_RADIO: RadioConfig = {
  txPowerDbm: 20,
  antennaGainDbi: 2,
  pathLossExp: 3.0,
  shadowSdDb: 6,
  fadingSdDb: 2,
  // PLACEHOLDER - calibrate from field tests (T-09).
  // Rough starting points: antenna at ground level loses some Fresnel
  // clearance; each concrete slab/wall is ~10-15 dB at 900 MHz.
  placementLossDb: {
    open: 0,
    pole: 0,
    surface: 8,
    'inside-thin': 25,
    'inside-thick': 40,
  },
}

const C = 299_792_458

// free-space loss at 1 m
export function pl1m(freqMhz = BAND.freqMhz): number {
  const lambda = C / (freqMhz * 1e6)
  return 20 * Math.log10((4 * Math.PI) / lambda)
}

export function meanRssi(distM: number, placement: Placement, cfg: RadioConfig = DEFAULT_RADIO): number {
  const d = Math.max(distM, 1)
  const pl = pl1m() + 10 * cfg.pathLossExp * Math.log10(d)
  return cfg.txPowerDbm + 2 * cfg.antennaGainDbi - pl - cfg.placementLossDb[placement]
}

export interface LinkSample {
  rssi: number
  snr: number
  ok: boolean // strong enough to decode (collisions are checked separately)
}

export function sampleLink(
  meanRssiDbm: number,
  shadowDb: number,
  sf: SF,
  rng: Rng,
  cfg: RadioConfig = DEFAULT_RADIO,
): LinkSample {
  const rssi = meanRssiDbm - shadowDb + gaussian(rng, 0, cfg.fadingSdDb)
  const snr = rssi - noiseFloorDbm()
  return { rssi, snr, ok: snr >= REQUIRED_SNR[sf] }
}

export const newShadow = (rng: Rng, cfg: RadioConfig = DEFAULT_RADIO) => gaussian(rng, 0, cfg.shadowSdDb)

// RSSI at which a link is right at the decode limit (for coverage drawing)
export const edgeRssi = (sf: SF) => noiseFloorDbm() + REQUIRED_SNR[sf]
