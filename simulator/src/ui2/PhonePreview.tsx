// What Omar's Flutter app could show for the same data: a stock Material 3
// layout (default deep-purple seed), so it can be matched later.
import type { Simulation } from '../engine/sim'
import { CLASSES, CLASS_NONE, SCORE_WARMUP } from '../engine/format'
import { ICONS } from './icons'
import { ago } from './useSimulator'

const I = ({ n, s = 22 }: { n: string; s?: number }) => (
  <svg width={s} height={s} viewBox="0 -960 960 960" aria-hidden>
    <path d={ICONS[n]} />
  </svg>
)

export function PhonePreview({ sim, placementLabel }: { sim: Simulation; placementLabel: string }) {
  const alerts = sim.alertList()
  const probe = sim.probeViews()[0]
  const lastRx = [...sim.log].reverse().find((p) => p.delivered)
  const rssi = lastRx ? Math.max(...lastRx.rx.filter((r) => r.outcome === 'ok').map((r) => r.rssi)) : null
  const mins = 9 * 60 + 41 + Math.floor(sim.t / 60)
  const time = `${String(Math.floor(mins / 60) % 24).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`

  return (
    <div className="ph">
      <div className="ph-screen">
        <div className="ph-status">
          <span>{time}</span>
          <span className="ph-st-icons">
            <I n="bluetooth" s={14} />
            <I n="signal_cellular_4_bar" s={13} />
            <I n="battery_5_bar" s={14} />
          </span>
        </div>
        <div className="ph-appbar">
          <div className="ph-title">Probe Kit</div>
        </div>
        <div className={`ph-conn ${lastRx ? 'on' : ''}`}>
          <span className="ph-led" />
          {lastRx ? `Gateway GW1 · Bluetooth · ${rssi?.toFixed(0)} dBm` : 'Waiting for gateway…'}
        </div>

        <div className="ph-body">
          <div className="ph-section">Alerts</div>
          {alerts.length === 0 && <div className="ph-empty">No alerts. Listening…</div>}
          {alerts.map((a) => {
            const live = sim.t - a.lastAt < 60
            return (
              <div key={a.probeId} className={`ph-card ${live ? 'live' : ''}`}>
                <div className="ph-score">{a.score}</div>
                <div className="ph-card-main">
                  <div className="ph-card-title">
                    Possible survivor <span className="ph-sim">SIM</span>
                  </div>
                  <div className="ph-card-sub">
                    Probe {a.probeId} · {a.topClass === CLASS_NONE ? 'unknown' : CLASSES[a.topClass]}
                  </div>
                </div>
                <div className="ph-card-time">{ago(sim.t, a.lastAt)}</div>
              </div>
            )
          })}

          <div className="ph-section">Probes</div>
          {probe && (
            <div className="ph-tile">
              <div className="ph-tile-icon">
                <I n="sensors" s={20} />
              </div>
              <div className="ph-card-main">
                <div className="ph-card-title">Probe {probe.id}</div>
                <div className="ph-card-sub">
                  {placementLabel} · battery {Math.round(probe.battery)}% · {probe.lastHeardAt == null ? 'not heard yet' : `heard ${ago(sim.t, probe.lastHeardAt)}`}
                </div>
              </div>
              <div className="ph-tile-score">{probe.score === SCORE_WARMUP ? '–' : probe.score}</div>
            </div>
          )}
        </div>

        <nav className="ph-nav">
          {(
            [
              ['notifications', 'Alerts', true],
              ['map', 'Map', false],
              ['sensors', 'Probes', false],
              ['sync', 'Sync', false],
            ] as const
          ).map(([icon, label, on]) => (
            <div key={label} className={`ph-dest ${on ? 'on' : ''}`}>
              <span className="ph-pill">
                <I n={icon} s={22} />
                {icon === 'notifications' && alerts.length > 0 && <span className="ph-badge">{alerts.length}</span>}
              </span>
              <span>{label}</span>
            </div>
          ))}
        </nav>
      </div>
    </div>
  )
}
