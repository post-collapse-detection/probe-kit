// Survivor Confidence Score, noisy-OR mix (docs/message-format.md).
// s = sound, v = vibration, c = rising CO2, each 0..1.
export function confidenceScore(s: number, v: number, c: number): number {
  const cl = (x: number) => Math.max(0, Math.min(1, x))
  return Math.round(100 * (1 - (1 - cl(s)) * (1 - 0.5 * cl(v)) * (1 - 0.3 * cl(c))))
}

export const ALERT_THRESHOLD = 60

// +100 ppm in 10 min counts as full CO2 evidence
export const co2Evidence = (trendPpm10min: number) => Math.max(0, Math.min(1, trendPpm10min / 100))
