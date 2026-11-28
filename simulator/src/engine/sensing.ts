// What a probe hears in one 1-second window, and what the classifier says.
// Detection is driven by a confusion matrix so we can swap in the real one
// from the model evaluation later (QR-01).

import type { Rng } from './rng'

export const C_SILENCE = 0
export const C_TAP = 1
export const C_VOICE = 2
export const C_DEBRIS = 3
export const C_MACHINE = 4
export const C_SIREN = 5

// rows = true class, cols = predicted. Rough guess for now; replace with the
// confusion matrix from held-out sessions once model v1 exists.
export const CONFUSION: number[][] = [
  /* silence */ [0.93, 0.02, 0.01, 0.02, 0.01, 0.01],
  /* tapping */ [0.04, 0.86, 0.01, 0.07, 0.01, 0.01],
  /* voice   */ [0.04, 0.01, 0.87, 0.01, 0.02, 0.05],
  /* debris  */ [0.03, 0.08, 0.01, 0.83, 0.04, 0.01],
  /* machine */ [0.02, 0.03, 0.02, 0.04, 0.84, 0.05],
  /* siren   */ [0.03, 0.01, 0.05, 0.01, 0.04, 0.86],
]

export interface Survivor {
  id: number
  x: number
  y: number
  conscious: boolean // unconscious: no tapping or voice, still breathes
  tapping: boolean // state, toggled by the sim
  calling: boolean
  nextChange: number // sim time of next behaviour change
  firstSoundAt: number | null // first tap or call (for time-to-alert)
}

export interface SiteNoise {
  machinery: boolean // rescue equipment running nearby
  siren: boolean
}

export interface WindowResult {
  predicted: number
  conf: number // 0..1
  geoImpulse: boolean
}

const TAP_RANGE_M = 9
const VOICE_RANGE_M = 7
const GEO_RANGE_M = 5

function hearProb(d: number, range: number) {
  return d >= range ? 0 : 1 - (d / range) ** 1.5
}

export function senseWindow(
  px: number,
  py: number,
  survivors: Survivor[],
  noise: SiteNoise,
  rng: Rng,
): WindowResult {
  // find the true dominant class this second
  let truth = C_SILENCE
  let geo = false
  for (const s of survivors) {
    if (!s.conscious) continue
    const d = Math.hypot(s.x - px, s.y - py)
    if (s.tapping && rng() < hearProb(d, TAP_RANGE_M)) {
      truth = C_TAP
      if (rng() < 0.9 * hearProb(d, GEO_RANGE_M)) geo = true
    } else if (s.calling && truth !== C_TAP && rng() < hearProb(d, VOICE_RANGE_M)) {
      truth = C_VOICE
    }
  }
  if (truth === C_SILENCE) {
    if (noise.machinery && rng() < 0.6) truth = C_MACHINE
    else if (noise.siren && rng() < 0.5) truth = C_SIREN
    else if (rng() < 0.01) truth = C_DEBRIS
  }
  // heavy machinery and settling debris also shake the geophone now and then
  if ((truth === C_MACHINE || truth === C_DEBRIS) && rng() < 0.15) geo = true

  const row = CONFUSION[truth]
  let r = rng()
  let predicted = row.length - 1
  for (let i = 0; i < row.length; i++) {
    r -= row[i]
    if (r <= 0) {
      predicted = i
      break
    }
  }
  const correct = predicted === truth
  const conf = correct ? 0.7 + 0.28 * rng() : 0.45 + 0.3 * rng()
  return { predicted, conf, geoImpulse: geo }
}

// A person breathing in a small void raises CO2 slowly; capped.
export function co2Rise(px: number, py: number, survivors: Survivor[], minutesElapsed: number): number {
  let rise = 0
  for (const s of survivors) {
    const d = Math.hypot(s.x - px, s.y - py)
    if (d > 3) continue
    rise += Math.min(320, 7 * minutesElapsed) * (1 - d / 3)
  }
  return rise
}
