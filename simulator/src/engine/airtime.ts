// Rolling one-hour airtime budget, same rule the firmware will follow (QR-05).
export class AirtimeBudget {
  private sends: { t: number; dur: number }[] = []

  constructor(
    private windowS = 3600,
    private limit = 0.1,
  ) {}

  private prune(now: number) {
    const from = now - this.windowS
    while (this.sends.length && this.sends[0].t + this.sends[0].dur <= from) this.sends.shift()
  }

  used(now: number): number {
    this.prune(now)
    const from = now - this.windowS
    let sum = 0
    for (const s of this.sends) sum += s.t + s.dur - Math.max(s.t, from)
    return sum
  }

  canSend(now: number, dur: number): boolean {
    return this.used(now) + dur <= this.windowS * this.limit
  }

  record(now: number, dur: number) {
    this.sends.push({ t: now, dur })
  }
}
