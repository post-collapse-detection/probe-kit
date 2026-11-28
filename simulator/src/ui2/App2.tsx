import { useEffect, useRef, useState } from 'react'
import type L from 'leaflet'
import { CLASSES, CLASS_NONE, SCORE_WARMUP, toHex } from '../engine/format'
import type { SF } from '../engine/lora'
import { SiteMap, toM } from './SiteMap'
import { SPEEDS, clock, ago, inFrame, useSimulator, type Speed } from './useSimulator'
import { ALERT_THRESHOLD } from '../engine/score'
import type { AlertView, Simulation } from '../engine/sim'
import { useKit } from './useKit'
import { CrossSection } from './CrossSection'
import { PhonePreview } from './PhonePreview'
import { RUBBLE_LABEL, POSITION_LABEL, PACKETS_PER_RUN, KIT_PROBE_ID, type Rubble, type Position } from './kit'
import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto-mono/400.css'
import './sartopo.css'
import './atak.css'
import './app2.css'

type Tab = 'site' | 'kit'

// Copernicus EMSR648 grading map (satellite image + their damage marks), cut
// to the site by tools/build_imagery.py
const IMAGERY = {
  url: './data/antakya-copernicus.jpg',
  bounds: [
    [36.19393, 36.142074],
    [36.22107, 36.179926],
  ] as [[number, number], [number, number]],
  attribution: 'Imagery: Copernicus EMS, 13 Feb 2023',
}

const PLACE: Record<string, string> = {
  open: 'no rubble',
  surface: 'surface',
  'inside-thin': 'in rubble',
  'inside-thick': 'deep rubble',
  pole: 'pole',
}

const PLACE_LONG: Record<string, string> = {
  open: 'No rubble',
  surface: 'On the surface',
  'inside-thin': 'Inside thin rubble',
  'inside-thick': 'Inside thick rubble',
  pole: 'On the pole, antenna up',
}

function Folder({ title, count, red, open, children }: { title: string; count?: number; red?: boolean; open?: boolean; children: React.ReactNode }) {
  return (
    <details open={open}>
      <summary>
        {title} {count != null && <span className={red && count ? 'st-n red' : 'st-n'}>{count}</span>}
      </summary>
      {children}
    </details>
  )
}

const STATUS: Record<string, string> = { new: 'New', checking: 'Checking', found: 'Found', false: 'False alarm', nothing: 'Watching' }
const statusOf = (a: AlertView) => (a.status === 'closed' ? a.outcome! : a.status)

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

// score over 15 minutes, as the phone received it. Drag sideways to look
// further back; it follows "now" again after "Back to now".
function ScoreGraph({ points, now }: { points: { t: number; score: number }[]; now: number }) {
  const W = 268
  const H = 70
  const span = 900
  const [back, setBack] = useState(0) // seconds before now that the right edge shows
  const drag = useRef<{ x0: number; back0: number; w: number } | null>(null)
  const first = points.length ? points[0].t : now
  const maxBack = Math.max(0, now - span - first)
  const b = Math.min(back, maxBack)
  const end = now - b
  const x = (t: number) => ((t - (end - span)) / span) * W
  const y = (v: number) => H - 4 - (v / 100) * (H - 8)
  const shown = points.filter((p) => p.t >= end - span && p.t <= end)
  const before = [...points].reverse().find((p) => p.t < end - span)
  const pts = before ? [{ t: end - span, score: before.score }, ...shown] : shown
  let d = ''
  pts.forEach((p, i) => {
    d += i === 0 ? `M${x(p.t).toFixed(1)},${y(p.score).toFixed(1)}` : `H${x(p.t).toFixed(1)}V${y(p.score).toFixed(1)}`
  })
  if (pts.length) d += `H${W}`
  return (
    <>
      <svg
        className={`st-graph ${maxBack > 0 ? 'can-drag' : ''}`}
        viewBox={`0 0 ${W} ${H + 14}`}
        role="img"
        aria-label="Score over 15 minutes, drag to scroll back"
        onPointerDown={(e) => {
          if (maxBack <= 0) return
          ;(e.target as Element).setPointerCapture?.(e.pointerId)
          drag.current = { x0: e.clientX, back0: b, w: e.currentTarget.getBoundingClientRect().width }
        }}
        onPointerMove={(e) => {
          const g = drag.current
          if (!g) return
          const dt = ((e.clientX - g.x0) / g.w) * span
          setBack(Math.max(0, Math.min(maxBack, g.back0 + dt)))
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <rect x="0" y="0" width={W} height={H} className="bg" />
        <line x1="0" x2={W} y1={y(ALERT_THRESHOLD)} y2={y(ALERT_THRESHOLD)} className="thr" />
        <text x={W - 3} y={y(ALERT_THRESHOLD) - 3} className="lbl" textAnchor="end">
          alert {ALERT_THRESHOLD}
        </text>
        {d && <path d={d} className="line" />}
        {!pts.length && (
          <text x={W / 2} y={H / 2 + 4} className="lbl" textAnchor="middle">
            no reports yet
          </text>
        )}
        <text x="0" y={H + 11} className="lbl">
          {b > 0 ? `T+${clock(Math.max(0, end - span))}` : '15 min ago'}
        </text>
        <text x={W} y={H + 11} className="lbl" textAnchor="end">
          {b > 0 ? `T+${clock(end)}` : 'now'}
        </text>
      </svg>
      <div className="st-graphnote">
        {b > 0 ? (
          <button type="button" className="st-link" onClick={() => setBack(0)}>
            Back to now
          </button>
        ) : (
          <span className="dim">{maxBack > 0 ? 'Drag the graph to look further back' : ''}</span>
        )}
      </div>
    </>
  )
}

function AlertSteps({ a, onStep }: { a: AlertView; onStep: (step: 'checking' | 'found' | 'false' | 'nothing' | 'reopen') => void }) {
  return (
    <div className={`st-alertbox ${statusOf(a)}`}>
      {a.status === 'new' && (
        <>
          <div>
            <b>New alert</b>
            {a.raised > 1 ? `, came back (${a.raised}x)` : ''}
          </div>
          <button type="button" onClick={() => onStep('checking')}>
            Send team to check
          </button>
        </>
      )}
      {a.status === 'checking' && (
        <>
          <div>
            <b>Team checking.</b> What did they find?
          </div>
          <div className="st-btnrow">
            <button type="button" onClick={() => onStep('found')}>
              Survivor found
            </button>
            <button type="button" onClick={() => onStep('false')}>
              False alarm
            </button>
            <button type="button" onClick={() => onStep('nothing')}>
              Nothing heard
            </button>
          </div>
        </>
      )}
      {a.status === 'closed' && (
        <>
          <div>
            <b>{a.outcome === 'found' ? 'Survivor found' : a.outcome === 'false' ? 'Closed as false alarm' : 'Nothing heard, still watching'}</b>
            {a.outcome !== 'found' && <span className="dim"> · comes back if the probe alerts again</span>}
          </div>
          <button type="button" className="st-link" onClick={() => onStep('reopen')}>
            Reopen
          </button>
        </>
      )}
    </div>
  )
}

function RateControl({ sim, id, onFast, onNormal }: { sim: Simulation; id: number; onFast: () => void; onNormal: () => void }) {
  const c = sim.configs.get(id)
  if (!c)
    return (
      <div className="st-rate">
        <span>Every 30 s (normal)</span>
        <button type="button" onClick={onFast}>
          Every 10 s for 10 min
        </button>
      </div>
    )
  if (c.state === 'sending')
    return (
      <div className="st-rate">
        <span className="dim">
          Sending CONFIG… {c.tries ? `(tried ${c.tries}x)` : '(waits for its next packet)'}
        </span>
      </div>
    )
  return (
    <div className="st-rate">
      <span>
        Every {c.settings.reportIntervalS} s{c.until != null ? `, ${mmss(Math.max(0, c.until - sim.t))} left` : ''}
      </span>
      <button type="button" onClick={onNormal}>
        Back to normal
      </button>
    </div>
  )
}

export function App2() {
  const [tab, setTab] = useState<Tab>('site')
  const s = useSimulator(tab === 'site')
  const [basemap, setBasemap] = useState<'streets' | 'imagery'>('streets')
  const k = useKit(tab === 'kit')
  const [cursor, setCursor] = useState<L.LatLng | null>(null)
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null)
  const seen = useRef(new Set<number>())
  const silenceLeft = s.sim ? s.sim.silenceLeft() : 0
  useEffect(() => setCursor(null), [tab])

  // red banner for each new alert on the site map
  const siteAlerts = s.sim ? s.sim.alertList() : []
  useEffect(() => {
    for (const a of siteAlerts) {
      const key = a.probeId * 1000 + a.raised
      if (a.status !== 'new' || seen.current.has(key)) continue
      seen.current.add(key)
      if (tab === 'site') setToast({ id: a.probeId, text: `Probe ${a.probeId}: possible survivor, score ${a.score}${a.raised > 1 ? ' (again)' : ''}` })
    }
  }, [siteAlerts, tab])
  useEffect(() => {
    seen.current.clear()
  }, [s.sim])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 6000)
    return () => clearTimeout(t)
  }, [toast])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') s.setTool('none')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [s])

  const playing = tab === 'site' ? s.playing : k.playing
  const setPlaying = tab === 'site' ? s.setPlaying : k.setPlaying
  const speed = tab === 'site' ? s.speed : k.speed
  const setSpeed = tab === 'site' ? s.setSpeed : k.setSpeed
  const t = tab === 'site' ? (s.sim?.t ?? 0) : k.sim.t
  const note = tab === 'site' ? s.note : k.note

  return (
    <div className="st-app">
      <header className="st-top">
        <span className="st-logo">probe-kit</span>
        <div className="st-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'site'} className={tab === 'site' ? 'on' : ''} onClick={() => setTab('site')}>
            Antakya site
          </button>
          <button type="button" role="tab" aria-selected={tab === 'kit'} className={tab === 'kit' ? 'on' : ''} onClick={() => setTab('kit')}>
            Our kit: test yard
          </button>
        </div>
        <div className="st-tb">
          <button type="button" onClick={() => setPlaying(!playing)}>
            {playing ? 'Pause' : 'Run'}
          </button>
          <span className="st-inline">Speed</span>
          <span className="st-seg" role="radiogroup" aria-label="Speed">
            {SPEEDS.map((v) => (
              <button type="button" key={v} role="radio" aria-checked={speed === v} className={speed === v ? 'on' : ''} onClick={() => setSpeed(v as Speed)}>
                {v}x
              </button>
            ))}
          </span>
          <button type="button" onClick={tab === 'site' ? s.actions.restart : k.actions.restart}>
            Restart
          </button>
          {tab === 'site' && (
            <>
              <span className="st-sep" />
              <button type="button" className={silenceLeft > 0 ? 'on' : ''} onClick={() => s.actions.silence(silenceLeft <= 0)} title="Machines off, rescuers call out and listen">
                {silenceLeft > 0 ? `Silence ${mmss(silenceLeft)} · End` : 'Silence 5 min'}
              </button>
              <span className="st-sep" />
              <button type="button" className={s.tool === 'probe' ? 'on' : ''} onClick={() => s.setTool(s.tool === 'probe' ? 'none' : 'probe')}>
                Add probe
              </button>
              <button type="button" className={s.tool === 'gateway' ? 'on' : ''} onClick={() => s.setTool(s.tool === 'gateway' ? 'none' : 'gateway')}>
                Add gateway
              </button>
              <span className="st-sep" />
              <button type="button" onClick={s.actions.copyCsv}>
                Copy CSV
              </button>
              {!inFrame && (
                <button type="button" onClick={s.actions.downloadCsv}>
                  Save CSV
                </button>
              )}
            </>
          )}
        </div>
        <span className="st-clock">T+{clock(t)}</span>
      </header>

      {tab === 'site' ? (
        <SiteTab s={s} cursor={cursor} setCursor={setCursor} toast={toast} setToast={setToast} note={note} basemap={basemap} setBasemap={setBasemap} />
      ) : (
        <KitTab k={k} cursor={cursor} setCursor={setCursor} note={note} />
      )}
    </div>
  )
}

function SiteTab({
  s,
  cursor,
  setCursor,
  toast,
  setToast,
  note,
  basemap,
  setBasemap,
}: {
  basemap: 'streets' | 'imagery'
  setBasemap: (b: 'streets' | 'imagery') => void
  s: ReturnType<typeof useSimulator>
  cursor: L.LatLng | null
  setCursor: (ll: L.LatLng | null) => void
  toast: { id: number; text: string } | null
  setToast: (t: null) => void
  note: string | null
}) {
  const { site, scenario, sim } = s
  if (s.error) return <div className="st-empty">Couldn't load the site map: {s.error}</div>
  if (!site || !scenario || !sim) return <div className="st-empty">Loading map…</div>

  const probes = sim.probeViews()
  const alerts = sim.alertList()
  const st = sim.stats
  const pct = st.sent ? ((100 * st.delivered) / st.sent).toFixed(1) : '0.0'
  const sel = s.selected != null ? probes.find((p) => p.id === s.selected) : undefined
  const selLast = sel ? [...sim.log].reverse().find((p) => p.probeId === sel.id && p.dir === 'up') : undefined
  const selAlert = sel ? sim.alerts.get(sel.id) : undefined
  const rs = sim.runScore()
  const tta = [...rs.timeToAlert].sort((a, b) => a - b)

  return (
    <div className="st-main">
      <aside className="st-side">
        {sel && (
          <details open className="st-selected">
            <summary>Probe {sel.id}</summary>
            <table className="st-kv">
              <tbody>
                <tr>
                  <td>Placement</td>
                  <td className="num">{PLACE_LONG[sel.placement]}</td>
                </tr>
                <tr>
                  <td>Score</td>
                  <td className="num">{sel.score === SCORE_WARMUP ? 'warming up' : sel.score}</td>
                </tr>
                <tr>
                  <td>Loudest sound</td>
                  <td className="num">{sel.topClass === CLASS_NONE ? '–' : CLASSES[sel.topClass]}</td>
                </tr>
                <tr>
                  <td>Battery</td>
                  <td className="num">{Math.round(sel.battery)}%</td>
                </tr>
                <tr>
                  <td>Last heard</td>
                  <td className="num">{sel.lastHeardAt == null ? 'never' : ago(sim.t, sel.lastHeardAt)}</td>
                </tr>
                <tr>
                  <td>Airtime this hour</td>
                  <td className="num">{(sim.airtimeUsed(sel.id) / 36).toFixed(2)}%</td>
                </tr>
              </tbody>
            </table>
            {selAlert && <AlertSteps a={selAlert} onStep={(step) => s.actions.alertStep(sel.id, step)} />}
            <div className="st-sub">Score history</div>
            <ScoreGraph key={sel.id} points={sim.history.get(sel.id) ?? []} now={sim.t} />
            <div className="st-sub">Report rate</div>
            <RateControl sim={sim} id={sel.id} onFast={() => s.actions.fastReports(sel.id)} onNormal={() => s.actions.normalReports(sel.id)} />
            {selLast && (
              <div className="st-bytes">
                <div className="dim">Last packet ({selLast.kind}, seq {selLast.seq})</div>
                <code>{toHex(selLast.bytes)}</code>
              </div>
            )}
            <button type="button" className="st-link" onClick={() => s.setSelected(null)}>
              Clear selection
            </button>
          </details>
        )}

        <Folder title="Alerts" count={sim.openAlerts()} red open>
          {alerts.length === 0 && <p className="st-hint">None yet.</p>}
          <table className="st-tbl">
            <tbody>
              {alerts.map((a) => (
                <tr key={a.probeId} className={`${s.selected === a.probeId ? 'sel' : ''} ${a.status === 'closed' ? 'closed' : ''}`} onClick={() => s.actions.focusProbe(a.probeId)}>
                  <td>
                    <i className={`st-dot ${statusOf(a) === 'new' ? 'red' : statusOf(a) === 'checking' ? 'amber' : statusOf(a) === 'found' ? 'green' : 'grey'}`} />
                  </td>
                  <td>{a.probeId}</td>
                  <td className="num">{a.score}</td>
                  <td>{STATUS[statusOf(a)]}</td>
                  <td className="dim">{ago(sim.t, a.lastAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Folder>

        <Folder title="Probes" count={probes.length}>
          <div className="st-scroll">
            <table className="st-tbl">
              <thead>
                <tr>
                  <th />
                  <th>ID</th>
                  <th>Where</th>
                  <th className="num">Score</th>
                  <th>Heard</th>
                </tr>
              </thead>
              <tbody>
                {probes.map((p) => (
                  <tr key={p.id} className={s.selected === p.id ? 'sel' : ''} onClick={() => s.actions.focusProbe(p.id)}>
                    <td>
                      <i className={`st-dot ${p.inAlert ? 'red' : p.silent ? 'grey' : 'blue'}`} />
                    </td>
                    <td>{p.id}</td>
                    <td>{PLACE[p.placement]}</td>
                    <td className="num">{p.score === SCORE_WARMUP ? '–' : p.score}</td>
                    <td className="dim">{p.lastHeardAt == null ? 'never' : ago(sim.t, p.lastHeardAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Folder>

        <Folder title="Gateways" count={scenario.gateways.length}>
          <table className="st-tbl">
            <tbody>
              {scenario.gateways.map((g) => (
                <tr key={g.id}>
                  <td>
                    <i className="st-sqr" />
                  </td>
                  <td>GW{g.id}</td>
                  <td className="dim">
                    {g.x.toFixed(0)} m E, {g.y.toFixed(0)} m N of centre
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Folder>

        <Folder title="Radio" open>
          <table className="st-kv">
            <tbody>
              <tr>
                <td>Packets sent</td>
                <td className="num">{st.sent}</td>
              </tr>
              <tr>
                <td>Delivered</td>
                <td className="num">{pct}%</td>
              </tr>
              <tr>
                <td>Lost, collision</td>
                <td className="num">{st.collisions}</td>
              </tr>
              <tr>
                <td>Lost, too weak</td>
                <td className="num">{st.weak}</td>
              </tr>
              <tr>
                <td>Lost, gateway was sending</td>
                <td className="num">{st.busy}</td>
              </tr>
              <tr>
                <td>Held, 10% airtime</td>
                <td className="num">{st.dutyBlocked}</td>
              </tr>
              <tr>
                <td>ACK / CONFIG sent</td>
                <td className="num">
                  {st.downSent}
                  {st.downSent ? ` (${((100 * st.downDelivered) / st.downSent).toFixed(0)}% arrived)` : ''}
                </td>
              </tr>
              <tr>
                <td>Probes silent &gt; 90 s</td>
                <td className="num">{probes.filter((p) => p.silent).length}</td>
              </tr>
            </tbody>
          </table>
        </Folder>

        <Folder title="Run score (answer key)">
          <p className="st-hint">The alerts checked against where the made-up survivors really are. Only the simulator knows this, the real kit can't.</p>
          <table className="st-kv">
            <tbody>
              <tr>
                <td>Survivors found</td>
                <td className="num">
                  {rs.found} of {rs.survivors}
                </td>
              </tr>
              <tr>
                <td>Missed, probe in range</td>
                <td className="num">
                  {rs.missed}
                  {rs.missedSilent ? ` (${rs.missedSilent} unconscious)` : ''}
                </td>
              </tr>
              <tr>
                <td>No probe within 9 m</td>
                <td className="num">{rs.outOfRange}</td>
              </tr>
              <tr>
                <td>Alerts, true / false</td>
                <td className="num">
                  {rs.trueAlerts} / {rs.falseAlerts}
                </td>
              </tr>
              <tr>
                <td>False alerts per hour</td>
                <td className="num">{sim.t >= 600 ? rs.falsePerHour.toFixed(1) : '–'}</td>
              </tr>
              <tr>
                <td>Time to first alert, median</td>
                <td className="num">{tta.length ? `${Math.round(tta[Math.floor(tta.length / 2)])} s` : '–'}</td>
              </tr>
              <tr>
                <td>Time to first alert, worst</td>
                <td className="num">{tta.length ? `${Math.round(tta[tta.length - 1])} s` : '–'}</td>
              </tr>
              <tr>
                <td>Within 60 s target</td>
                <td className="num">{tta.length ? `${rs.within60} of ${tta.length}` : '–'}</td>
              </tr>
            </tbody>
          </table>
        </Folder>

        <Folder title="Layers" open>
          <fieldset className="st-radio stack st-base">
            <legend>Base map</legend>
            <label>
              <input type="radio" name="basemap" checked={basemap === 'streets'} onChange={() => setBasemap('streets')} /> Streets (night)
            </label>
            <label>
              <input type="radio" name="basemap" checked={basemap === 'imagery'} onChange={() => setBasemap('imagery')} /> Copernicus satellite map, 13 Feb 2023
            </label>
          </fieldset>
          <label className="st-chk">
            <input type="checkbox" checked={s.showLinks} onChange={(e) => s.setShowLinks(e.target.checked)} /> Radio links
          </label>
          <label className="st-chk">
            <input type="checkbox" checked={s.showSurvivors} onChange={(e) => s.setShowSurvivors(e.target.checked)} /> Survivors (answer key)
          </label>
          <div className="st-legend">
            <span>
              <i className="sw ad" />
              Destroyed
            </span>
            <span>
              <i className="sw am" />
              Damaged
            </span>
            <span>
              <i className="sw ap" />
              Possibly damaged
            </span>
          </div>
        </Folder>

        <Folder title="Scenario">
          <div className="st-form">
            <fieldset className="st-radio wide">
              <legend>Spreading factor</legend>
              {([7, 8, 9, 10, 11, 12] as SF[]).map((v) => (
                <label key={v}>
                  <input type="radio" name="site-sf" checked={s.draft.sf === v} onChange={() => s.setDraft({ ...s.draft, sf: v })} /> SF{v}
                </label>
              ))}
            </fieldset>
            <label>
              Probes
              <input type="number" min={1} max={200} value={s.draft.probes} onChange={(e) => s.setDraft({ ...s.draft, probes: Math.max(1, Math.min(200, Number(e.target.value) || 1)) })} />
            </label>
            <label>
              Survivors
              <input type="number" min={0} max={40} value={s.draft.survivors} onChange={(e) => s.setDraft({ ...s.draft, survivors: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} />
            </label>
            <label>
              Seed
              <input type="number" value={s.draft.seed} onChange={(e) => s.setDraft({ ...s.draft, seed: Number(e.target.value) || 1 })} />
            </label>
            <button type="button" onClick={s.actions.apply}>
              Build
            </button>
          </div>
        </Folder>

        <Folder title="Packet log">
          <table className="st-tbl log">
            <tbody>
              {sim.log
                .slice(-12)
                .reverse()
                .map((p) => (
                  <tr key={p.n} className={p.delivered ? '' : 'lost'}>
                    <td className="dim">{clock(p.t)}</td>
                    <td>{p.probeId}</td>
                    <td>{p.dir === 'down' ? `↓ ${p.kind === 'ack' ? 'ack' : 'cfg'}` : p.kind === 'hello' ? 'hello' : p.alert ? 'ALERT' : 'rpt'}</td>
                    <td className="dim">{p.rx.map((r) => (r.outcome === 'ok' ? `${r.rssi.toFixed(0)}` : r.outcome === 'weak' ? 'weak' : r.outcome === 'busy' ? 'busy' : 'coll')).join(' / ')}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Folder>

        <p className="st-foot">Building damage is the real Copernicus EMS grading (EMSR648). Probes, gateways and survivors are made up for training.</p>
      </aside>

      <div className="st-mapwrap">
        <SiteMap
          skin="atak"
          site={site}
          sim={sim}
          frame={s.frame}
          showSurvivors={s.showSurvivors}
          showLinks={s.showLinks}
          tool={s.tool}
          selected={s.selected}
          focus={s.focus}
          onSelect={s.setSelected}
          onAdd={s.actions.add}
          onMove={s.actions.move}
          onRemove={s.actions.remove}
          onCursor={setCursor}
          zoomPosition="topleft"
          imagery={IMAGERY}
          basemap={basemap}
        />
        {toast && (
          <button
            type="button"
            className="ak-toast"
            onClick={() => {
              s.actions.focusProbe(toast.id)
              setToast(null)
            }}
          >
            <svg className="ak-ico" viewBox="0 -960 960 960" aria-hidden>
              <path d="m40-120 440-760 440 760H40Zm104-60h672L480-760 144-180Zm361.5-65.68q8.5-8.67 8.5-21.5 0-12.82-8.68-21.32-8.67-8.5-21.5-8.5-12.82 0-21.32 8.68-8.5 8.67-8.5 21.5 0 12.82 8.68 21.32 8.67 8.5 21.5 8.5 12.82 0 21.32-8.68ZM454-348h60v-224h-60v224Zm26-122Z" />
            </svg>
            {toast.text}
          </button>
        )}
        {s.tool !== 'none' && <div className="st-mode">Click the map to place a {s.tool}. Drag to move, right-click to delete, Esc to stop.</div>}
        {note && <div className="st-note">{note}</div>}
        <div className="ak-coord ak-mono">{cursor ? `${cursor.lat.toFixed(5)}°N  ${cursor.lng.toFixed(5)}°E` : `${site.center[1].toFixed(5)}°N  ${site.center[0].toFixed(5)}°E`}</div>
      </div>
    </div>
  )
}

function KitTab({ k, cursor, setCursor, note }: { k: ReturnType<typeof useKit>; cursor: L.LatLng | null; setCursor: (ll: L.LatLng | null) => void; note: string | null }) {
  const { sim, site, setup, test, results, distances } = k
  const probe = sim.probeViews()[0]
  const alerts = sim.alertList()
  const tapping = sim.survivors[0]?.tapping ?? false
  const other = distances.find((d) => d !== setup.distance) ?? distances[1]
  const gx = setup.distance
  const extras = [
    { key: 'tap', x: 1.4, y: 0.8, html: '<span></span><b class="ak-lbl tap-lbl">Tapper</b>', cls: `surv atak ${tapping ? 'active' : ''}`, size: [16, 16] as [number, number] },
    { key: 'alt', x: other, y: 0, html: '<span class="alt-sq"></span><span class="ak-lbl">other GW spot</span>', cls: 'kit-alt', size: [14, 14] as [number, number] },
    { key: 'ph1', x: gx + 9, y: 14, html: '<span class="ph-ic"></span><span class="ak-lbl">Phone 1</span>', cls: 'kit-phone', size: [10, 16] as [number, number] },
    { key: 'ph2', x: gx + 14, y: -12, html: '<span class="ph-ic"></span><span class="ak-lbl">Phone 2</span>', cls: 'kit-phone', size: [10, 16] as [number, number] },
    { key: 'ph3', x: gx + 22, y: 4, html: '<span class="ph-ic"></span><span class="ak-lbl">Phone 3</span>', cls: 'kit-phone', size: [10, 16] as [number, number] },
  ]
  const rows = [...results.values()]
  const pdr = test ? (100 * test.received) / Math.max(1, test.sent) : 0
  const xy = cursor ? toM(site, cursor) : null

  return (
    <div className="kit-main">
      <aside className="st-side">
        <Folder title="Field test" open>
          <div className="st-form one">
            <fieldset className="st-radio stack">
              <legend>Rubble</legend>
              {(Object.keys(RUBBLE_LABEL) as Rubble[]).map((r) => (
                <label key={r}>
                  <input type="radio" name="rubble" checked={setup.rubble === r} onChange={() => k.actions.change({ rubble: r })} /> {RUBBLE_LABEL[r]}
                </label>
              ))}
            </fieldset>
            <fieldset className="st-radio stack" disabled={setup.rubble === 'none'}>
              <legend>Probe position</legend>
              {(Object.keys(POSITION_LABEL) as Position[]).map((p) => (
                <label key={p}>
                  <input type="radio" name="position" checked={setup.position === p} onChange={() => k.actions.change({ position: p })} /> {POSITION_LABEL[p]}
                </label>
              ))}
            </fieldset>
            <fieldset className="st-radio">
              <legend>Distance to gateway</legend>
              {([0, 1] as const).map((i) => (
                <label key={i}>
                  <input type="radio" name="dist" checked={setup.distance === distances[i]} onChange={() => k.actions.change({ distance: distances[i] })} />
                  <input type="number" className="st-num" min={5} max={2000} value={distances[i]} onChange={(e) => k.actions.setDistance(i, Number(e.target.value))} /> m
                </label>
              ))}
            </fieldset>
            <fieldset className="st-radio">
              <legend>Spreading factor</legend>
              {([7, 10] as SF[]).map((sf) => (
                <label key={sf}>
                  <input type="radio" name="sf" checked={setup.sf === sf} onChange={() => k.actions.change({ sf })} /> SF{sf}
                </label>
              ))}
            </fieldset>
          </div>
          <div className="st-runrow">
            {!test || test.done ? (
              <button type="button" onClick={k.actions.run}>
                Send {PACKETS_PER_RUN} packets
              </button>
            ) : (
              <button type="button" onClick={k.actions.stop}>
                Stop
              </button>
            )}
          </div>
          {test && (
            <div className="st-progress">
              <div className="st-bar">
                <div style={{ width: `${(100 * test.sent) / PACKETS_PER_RUN}%` }} />
              </div>
              <table className="st-kv">
                <tbody>
                  <tr>
                    <td>Sent</td>
                    <td className="num">
                      {test.sent} / {PACKETS_PER_RUN}
                    </td>
                  </tr>
                  <tr>
                    <td>Received</td>
                    <td className="num">{test.received}</td>
                  </tr>
                  <tr>
                    <td>Delivery</td>
                    <td className={`num ${test.sent && pdr < 90 ? 'bad' : ''}`}>{pdr.toFixed(1)}%</td>
                  </tr>
                  <tr>
                    <td>Mean RSSI</td>
                    <td className="num">{test.result().meanRssi?.toFixed(1) ?? '–'} dBm</td>
                  </tr>
                  <tr>
                    <td>Mean SNR</td>
                    <td className="num">{test.result().meanSnr?.toFixed(1) ?? '–'} dB</td>
                  </tr>
                  <tr>
                    <td>Packet gap</td>
                    <td className="num">{test.interval.toFixed(1)} s (10% airtime)</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </Folder>

        <Folder title="Results" count={rows.length} open>
          {rows.length === 0 ? (
            <p className="st-hint">Finished runs show up here. The plan has 2 rubble thicknesses × 3 positions × 2 distances × 2 SFs, plus the no-rubble runs.</p>
          ) : (
            <>
              <div className="st-scroll">
                <table className="st-tbl res">
                  <thead>
                    <tr>
                      <th>Rubble</th>
                      <th>Position</th>
                      <th className="num">m</th>
                      <th>SF</th>
                      <th className="num">Deliv.</th>
                      <th className="num">RSSI</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const p = (100 * r.received) / Math.max(1, r.sent)
                      return (
                        <tr key={`${r.setup.rubble}${r.setup.position}${r.setup.distance}${r.setup.sf}`}>
                          <td>{r.setup.rubble}</td>
                          <td>{r.setup.rubble === 'none' ? '–' : r.setup.position}</td>
                          <td className="num">{r.setup.distance}</td>
                          <td>{r.setup.sf}</td>
                          <td className={`num ${p >= 90 ? 'good' : 'bad'}`}>{p.toFixed(1)}%</td>
                          <td className="num">{r.meanRssi?.toFixed(0) ?? '–'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <div className="st-runrow">
                <button type="button" onClick={k.actions.copyResults}>
                  Copy results CSV
                </button>
                <button type="button" onClick={k.actions.clearResults}>
                  Clear
                </button>
              </div>
            </>
          )}
        </Folder>

        <Folder title={`Probe ${KIT_PROBE_ID}`} open>
          <table className="st-kv">
            <tbody>
              <tr>
                <td>Score</td>
                <td className={`num ${probe?.inAlert ? 'bad' : ''}`}>{!probe || probe.score === SCORE_WARMUP ? 'warming up' : probe.score}</td>
              </tr>
              <tr>
                <td>Loudest sound</td>
                <td className="num">{!probe || probe.topClass === CLASS_NONE ? '–' : CLASSES[probe.topClass]}</td>
              </tr>
              <tr>
                <td>Tapper</td>
                <td className="num">{tapping ? 'tapping' : 'resting'}</td>
              </tr>
              <tr>
                <td>Alerts so far</td>
                <td className="num">{alerts.length}</td>
              </tr>
              <tr>
                <td>Last heard</td>
                <td className="num">{probe?.lastHeardAt == null ? 'never' : ago(sim.t, probe.lastHeardAt)}</td>
              </tr>
            </tbody>
          </table>
        </Folder>

        <p className="st-foot">Losses through rubble are placeholders until the real field tests. The yard layout is generic; the site isn't chosen yet.</p>
      </aside>

      <div className="st-mapwrap">
        <SiteMap
          skin="atak"
          site={site}
          sim={sim}
          frame={k.frame}
          showSurvivors={false}
          showLinks
          links={test && !test.done ? test.log.map((p) => ({ ...p, t: p.t - test.t + sim.t })) : undefined}
          extras={extras}
          rings={distances.map((d) => ({ x: 0, y: 0, r: d, label: `${d} m` }))}
          tool="none"
          selected={null}
          focus={null}
          maxZoom={21}
          onSelect={() => {}}
          onAdd={() => {}}
          onMove={() => {}}
          onRemove={() => {}}
          onCursor={setCursor}
        />
        {note && <div className="st-note">{note}</div>}
        <div className="ak-coord ak-mono">{xy ? `${xy[0].toFixed(1)} m E, ${xy[1].toFixed(1)} m N of pile` : 'Pile at 0, 0'}</div>
      </div>

      <aside className="kit-right">
        <section className="kit-panel">
          <h3>Pile cross-section</h3>
          <CrossSection setup={setup} alert={!!probe?.inAlert} tapping={tapping} />
        </section>
        <section className="kit-panel phone">
          <h3>Phone app preview</h3>
          <PhonePreview sim={sim} placementLabel={setup.rubble === 'none' ? 'No rubble' : POSITION_LABEL[setup.position]} />
        </section>
      </aside>
    </div>
  )
}
