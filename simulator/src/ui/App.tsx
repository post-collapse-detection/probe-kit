import { useEffect, useMemo, useRef, useState } from 'react'
import { Simulation, type Scenario } from '../engine/sim'
import { CLASSES, CLASS_NONE, SIM_PROBE_ID_MIN, toHex } from '../engine/format'
import { packetsToCsv } from '../engine/csv'
import type { SF } from '../engine/lora'
import { MapView, type EditTool } from './MapView'
import { loadSite, type Site } from './site'
import { buildScenario, DEFAULT_OPTIONS, type ScenarioOptions } from './scenario'
import { T } from './theme'

const SPEEDS = [1, 10, 60] as const

const clock = (t: number) => {
  const s = Math.floor(t)
  const hh = String(Math.floor(s / 3600)).padStart(2, '0')
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

const ago = (now: number, t: number) => {
  const d = Math.max(0, Math.round(now - t))
  return d < 60 ? `${d} s ago` : `${Math.floor(d / 60)} min ago`
}

const inFrame = (() => {
  try {
    return window.self !== window.top
  } catch {
    return true
  }
})()

export function App() {
  const [site, setSite] = useState<Site | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opts, setOpts] = useState<ScenarioOptions>(DEFAULT_OPTIONS)
  const [draft, setDraft] = useState<ScenarioOptions>(DEFAULT_OPTIONS)
  const [scenario, setScenario] = useState<Scenario | null>(null)
  const [runId, setRunId] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(10)
  const [frame, setFrame] = useState(0)
  const [showSurvivors, setShowSurvivors] = useState(false)
  const [showLinks, setShowLinks] = useState(true)
  const [tool, setTool] = useState<EditTool>('none')
  const [selected, setSelected] = useState<number | null>(null)
  const [focus, setFocus] = useState<{ x: number; y: number; n: number } | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    loadSite()
      .then((s) => {
        setSite(s)
        setScenario(buildScenario(s, DEFAULT_OPTIONS))
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  // a new Simulation whenever the scenario changes (edits restart the run)
  const sim = useMemo(() => (scenario ? new Simulation(scenario) : null), [scenario, runId])

  const simRef = useRef(sim)
  simRef.current = sim
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    let acc = 0
    const loop = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000)
      last = now
      const s = simRef.current
      if (s && playing) {
        acc += dt * speed
        const whole = Math.floor(acc)
        if (whole > 0) {
          s.advance(whole)
          acc -= whole
        }
      }
      setFrame((f) => f + 1)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing, speed])

  useEffect(() => {
    if (!note) return
    const id = setTimeout(() => setNote(null), 3500)
    return () => clearTimeout(id)
  }, [note])

  if (error) return <div className="empty">The site map didn't load: {error}. Check that data/antakya.json sits next to the page.</div>
  if (!site || !scenario || !sim) return <div className="empty">Loading the Antakya site map…</div>

  const probes = sim.probeViews()
  const alerts = sim.alertList()
  const st = sim.stats
  const reporting = probes.filter((p) => p.lastHeardAt != null && !p.silent).length
  const silent = probes.filter((p) => p.silent).length
  const deliveryPct = st.sent ? Math.round((100 * st.delivered) / st.sent) : 0
  const recent = sim.log.slice(-9).reverse()

  const edit = (next: Scenario, msg: string) => {
    setScenario(next)
    setNote(msg)
  }
  const nextProbeId = () => Math.max(SIM_PROBE_ID_MIN, ...scenario.probes.map((p) => p.id)) + 1

  const apply = () => {
    setOpts(draft)
    setScenario(buildScenario(site, draft))
    setSelected(null)
    setNote('New scenario built from the settings')
  }

  const csv = () => packetsToCsv(sim.log)
  const copyCsv = async () => {
    try {
      await navigator.clipboard.writeText(csv())
      setNote(`Copied ${sim.log.length} packets as CSV`)
    } catch {
      setNote('Copy was blocked by the browser')
    }
  }
  const downloadCsv = () => {
    const url = URL.createObjectURL(new Blob([csv()], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `probe-kit-run-seed${opts.seed}-sf${scenario.sf}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="app">
      <header className="bar">
        <div className="where">
          <h1>{site.name}</h1>
          <p>Training run with fictional survivors on real 2023 damage data</p>
        </div>

        <div className="playback" role="group" aria-label="Playback">
          <button type="button" className="btn primary" onClick={() => setPlaying((p) => !p)}>
            {playing ? 'Pause' : 'Play'}
          </button>
          <div className="seg" role="radiogroup" aria-label="Speed">
            {SPEEDS.map((s) => (
              <button
                type="button"
                key={s}
                role="radio"
                aria-checked={speed === s}
                className={speed === s ? 'on' : ''}
                onClick={() => setSpeed(s)}
              >
                {s}×
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setRunId((r) => r + 1)
              setSelected(null)
              setNote('Run restarted with the same seed')
            }}
          >
            Restart
          </button>
        </div>

        <div className="clock" aria-label="Time since probes were placed">
          <span className="clock-t">T+{clock(sim.t)}</span>
          <span className="clock-sub">
            SF{scenario.sf}, seed {scenario.seed}
          </span>
        </div>
      </header>

      <main className="body">
        <section className="stage">
          <MapView
            site={site}
            sim={sim}
            frame={frame}
            showSurvivors={showSurvivors}
            showLinks={showLinks}
            tool={tool}
            selected={selected}
            focus={focus}
            onSelect={setSelected}
            onAdd={(kind, x, y) => {
              if (kind === 'probe') {
                edit({ ...scenario, probes: [...scenario.probes, { id: nextProbeId(), x, y, placement: 'surface' }] }, 'Probe added, run restarted')
              } else {
                const id = Math.max(0, ...scenario.gateways.map((g) => g.id)) + 1
                edit({ ...scenario, gateways: [...scenario.gateways, { id, x, y }] }, `Gateway ${id} added, run restarted`)
              }
            }}
            onMove={(kind, id, x, y) => {
              if (kind === 'probe') setScenario({ ...scenario, probes: scenario.probes.map((p) => (p.id === id ? { ...p, x, y } : p)) })
              else setScenario({ ...scenario, gateways: scenario.gateways.map((g) => (g.id === id ? { ...g, x, y } : g)) })
            }}
            onRemove={(kind, id) => {
              if (kind === 'probe') edit({ ...scenario, probes: scenario.probes.filter((p) => p.id !== id) }, `Probe ${id} removed`)
              else if (scenario.gateways.length > 1) edit({ ...scenario, gateways: scenario.gateways.filter((g) => g.id !== id) }, `Gateway ${id} removed`)
              else setNote('Keep at least one gateway')
            }}
          />

          <aside className="legend" aria-label="Map legend">
            <div className="lg-row"><i className="sw destroyed" />Destroyed</div>
            <div className="lg-row"><i className="sw damaged" />Damaged</div>
            <div className="lg-row"><i className="sw possibly" />Possibly damaged</div>
            <div className="lg-row"><i className="sw intact" />No visible damage</div>
            <div className="lg-gap" />
            <div className="lg-row"><i className="sym probe" />Probe reporting</div>
            <div className="lg-row"><i className="sym in-alert" />Probe in alert</div>
            <div className="lg-row"><i className="sym silent" />Probe silent (90 s)</div>
            <div className="lg-row"><i className="sym gw" />Gateway</div>
            {showSurvivors && <div className="lg-row"><i className="sym surv">×</i>Survivor (hidden in a real search)</div>}
          </aside>

          {note && <div className="note" role="status">{note}</div>}

          <div className="feed" aria-label="Latest packets">
            {recent.map((p) => (
              <div key={p.n} className={`pk ${p.delivered ? '' : 'lost'}`}>
                <span className="pk-t">{clock(p.t)}</span>
                <span className="pk-id">{p.probeId}</span>
                <span className="pk-k">{p.kind === 'report' ? (p.alert ? 'alert' : 'report') : 'hello'}</span>
                <span className="pk-rx">
                  {p.rx.map((r) => (
                    <b key={r.gw} className={r.outcome}>
                      GW{r.gw} {r.outcome === 'ok' ? `${r.rssi.toFixed(0)} dBm` : r.outcome === 'weak' ? 'too weak' : 'collision'}
                    </b>
                  ))}
                </span>
                <span className="pk-hex">{toHex(p.bytes)}</span>
              </div>
            ))}
          </div>
        </section>

        <aside className="side">
          <section className="panel">
            <h2>
              Alerts <span className="count">{alerts.length}</span>
            </h2>
            {alerts.length === 0 ? (
              <p className="quiet">No probe has crossed the alert score yet. Survivors tap in bursts, so give it a few minutes.</p>
            ) : (
              <ul className="alerts">
                {alerts.map((a) => {
                  const p = scenario.probes.find((q) => q.id === a.probeId)
                  return (
                    <li key={a.probeId}>
                      <button
                        type="button"
                        className={`alert ${selected === a.probeId ? 'sel' : ''} ${sim.t - a.lastAt > 60 ? 'stale' : ''}`}
                        onClick={() => {
                          setSelected(a.probeId)
                          if (p) setFocus({ x: p.x, y: p.y, n: Date.now() })
                        }}
                      >
                        <span className="a-score">{a.score}</span>
                        <span className="a-main">
                          <span className="a-id">Probe {a.probeId}</span>
                          <span className="a-cls">{a.topClass === CLASS_NONE ? '' : CLASSES[a.topClass]}</span>
                        </span>
                        <span className="a-time">
                          <span>first {clock(a.firstAt)}</span>
                          <span>{ago(sim.t, a.lastAt)}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="panel">
            <h2>Radio and probes</h2>
            <dl className="kv">
              <dt>Probes reporting</dt>
              <dd>
                {reporting}/{probes.length}
              </dd>
              <dt>Silent over 90 s</dt>
              <dd className={silent ? 'warn' : ''}>{silent}</dd>
              <dt>Packets delivered</dt>
              <dd>
                {deliveryPct}% <small>of {st.sent}</small>
              </dd>
              <dt>Lost to collisions</dt>
              <dd>{st.collisions}</dd>
              <dt>Too weak to decode</dt>
              <dd>{st.weak}</dd>
              <dt>Held back by 10% airtime</dt>
              <dd>{st.dutyBlocked}</dd>
              <dt>Duplicates dropped</dt>
              <dd>{st.duplicates}</dd>
            </dl>
            <div className="meter" aria-hidden>
              <div style={{ width: `${deliveryPct}%`, background: T.probe }} />
            </div>
          </section>

          <section className="panel">
            <h2>Map</h2>
            <label className="check">
              <input type="checkbox" checked={showLinks} onChange={(e) => setShowLinks(e.target.checked)} />
              Radio links (last 6 s)
            </label>
            <label className="check">
              <input type="checkbox" checked={showSurvivors} onChange={(e) => setShowSurvivors(e.target.checked)} />
              Show survivors
            </label>
            <div className="seg tools" role="radiogroup" aria-label="Map tool">
              {(
                [
                  ['none', 'Look'],
                  ['probe', 'Place probe'],
                  ['gateway', 'Place gateway'],
                ] as const
              ).map(([k, label]) => (
                <button type="button" key={k} role="radio" aria-checked={tool === k} className={tool === k ? 'on' : ''} onClick={() => setTool(k)}>
                  {label}
                </button>
              ))}
            </div>
            {tool !== 'none' && <p className="quiet">Click the map to place. Drag to move, right-click to remove. Changes restart the run.</p>}
          </section>

          <section className="panel">
            <h2>Scenario</h2>
            <div className="form">
              <label>
                Spreading factor
                <select value={draft.sf} onChange={(e) => setDraft({ ...draft, sf: Number(e.target.value) as SF })}>
                  {[7, 8, 9, 10, 11, 12].map((sf) => (
                    <option key={sf} value={sf}>
                      SF{sf}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Probes
                <input type="number" min={1} max={200} value={draft.probes} onChange={(e) => setDraft({ ...draft, probes: Math.max(1, Math.min(200, Number(e.target.value) || 1)) })} />
              </label>
              <label>
                Survivors
                <input type="number" min={0} max={40} value={draft.survivors} onChange={(e) => setDraft({ ...draft, survivors: Math.max(0, Math.min(40, Number(e.target.value) || 0)) })} />
              </label>
              <label>
                Seed
                <input type="number" value={draft.seed} onChange={(e) => setDraft({ ...draft, seed: Number(e.target.value) || 1 })} />
              </label>
            </div>
            <button type="button" className="btn wide" onClick={apply}>
              Build scenario
            </button>
          </section>

          <section className="panel">
            <h2>Packet log</h2>
            <p className="quiet">{sim.log.length} packets, one CSV row each.</p>
            <div className="row">
              <button type="button" className="btn" onClick={copyCsv}>
                Copy CSV
              </button>
              {!inFrame && (
                <button type="button" className="btn" onClick={downloadCsv}>
                  Download CSV
                </button>
              )}
            </div>
          </section>
        </aside>
      </main>
    </div>
  )
}
