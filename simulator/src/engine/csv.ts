// One row per packet (FR-11). Columns are what the report and Mohammed's
// field logs use, so the two can be compared directly later.
import type { PacketLog } from './sim'
import { toHex } from './format'

export const CSV_HEADER = [
  'n',
  'time_s',
  'probe_id',
  'dir',
  'type',
  'seq',
  'airtime_ms',
  'score',
  'alert',
  'delivered',
  'best_rssi_dbm',
  'best_snr_db',
  'outcomes',
  'hex',
]

export function packetsToCsv(rows: PacketLog[]): string {
  const lines = [CSV_HEADER.join(',')]
  for (const r of rows) {
    const best = r.rx.reduce((a, b) => (b.rssi > a.rssi ? b : a), r.rx[0])
    lines.push(
      [
        r.n,
        r.t.toFixed(3),
        r.probeId,
        r.dir,
        r.kind,
        r.seq,
        (r.airtime * 1000).toFixed(1),
        r.score ?? '',
        r.alert ? 1 : 0,
        r.delivered ? 1 : 0,
        best ? best.rssi.toFixed(1) : '',
        best ? best.snr.toFixed(1) : '',
        r.rx.map((x) => `gw${x.gw}:${x.outcome}`).join(' '),
        toHex(r.bytes),
      ].join(','),
    )
  }
  return lines.join('\n') + '\n'
}
