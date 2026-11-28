// Shared state for both layouts: site loading, the simulation, the clock loop,
// scenario edits. Layouts only decide how it looks.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Simulation, DEFAULT_SETTINGS, type Scenario, type AlertOutcome } from '../engine/sim'
import { SIM_PROBE_ID_MIN } from '../engine/format'
import { packetsToCsv } from '../engine/csv'
import { loadSite, type Site } from './site'
import { buildScenario, DEFAULT_OPTIONS, type ScenarioOptions } from './scenario'

export const SPEEDS = [1, 10, 60] as const
export type Speed = (typeof SPEEDS)[number]
export type Tool = 'none' | 'probe' | 'gateway'

export const clock = (t: number) => {
  const s = Math.floor(t)
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':')
}

export const ago = (now: number, t: number) => {
  const d = Math.max(0, Math.round(now - t))
  return d < 60 ? `${d}s ago` : `${Math.floor(d / 60)}m ago`
}

export const inFrame = (() => {
  try {
    return window.self !== window.top
  } catch {
    return true
  }
})()

export function useSimulator(active = true) {
  const [site, setSite] = useState<Site | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<ScenarioOptions>(DEFAULT_OPTIONS)
  const [scenario, setScenario] = useState<Scenario | null>(null)
  const [runId, setRunId] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<Speed>(10)
  const [frame, setFrame] = useState(0)
  const [showSurvivors, setShowSurvivors] = useState(false)
  const [showLinks, setShowLinks] = useState(true)
  const [tool, setTool] = useState<Tool>('none')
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

  const sim = useMemo(() => (scenario ? new Simulation(scenario) : null), [scenario, runId])
  const simRef = useRef(sim)
  simRef.current = sim

  // the clock; React re-renders ~6 times a second, which is plenty for panels
  useEffect(() => {
    if (!active) return
    let raf = 0
    let last = performance.now()
    let acc = 0
    let lastPaint = 0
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
      if (now - lastPaint > 160) {
        lastPaint = now
        setFrame((f) => f + 1)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [active, playing, speed])

  useEffect(() => {
    if (!note) return
    const id = setTimeout(() => setNote(null), 3500)
    return () => clearTimeout(id)
  }, [note])

  const actions = {
    restart() {
      setRunId((r) => r + 1)
      setSelected(null)
      setNote('Run restarted with the same seed')
    },
    apply() {
      if (!site) return
      setScenario(buildScenario(site, draft))
      setSelected(null)
      setNote('New scenario built')
    },
    focusProbe(id: number) {
      const p = scenario?.probes.find((q) => q.id === id)
      setSelected(id)
      if (p) setFocus({ x: p.x, y: p.y, n: Date.now() })
    },
    add(kind: 'probe' | 'gateway', x: number, y: number) {
      if (!scenario) return
      if (kind === 'probe') {
        const id = Math.max(SIM_PROBE_ID_MIN, ...scenario.probes.map((p) => p.id)) + 1
        setScenario({ ...scenario, probes: [...scenario.probes, { id, x, y, placement: 'surface' }] })
        setNote(`Probe ${id} placed, run restarted`)
      } else {
        const id = Math.max(0, ...scenario.gateways.map((g) => g.id)) + 1
        setScenario({ ...scenario, gateways: [...scenario.gateways, { id, x, y }] })
        setNote(`Gateway ${id} placed, run restarted`)
      }
    },
    move(kind: 'probe' | 'gateway', id: number, x: number, y: number) {
      if (!scenario) return
      if (kind === 'probe') setScenario({ ...scenario, probes: scenario.probes.map((p) => (p.id === id ? { ...p, x, y } : p)) })
      else setScenario({ ...scenario, gateways: scenario.gateways.map((g) => (g.id === id ? { ...g, x, y } : g)) })
      setNote(`${kind === 'probe' ? 'Probe' : 'Gateway'} ${id} moved, run restarted`)
    },
    remove(kind: 'probe' | 'gateway', id: number) {
      if (!scenario) return
      if (kind === 'probe') {
        setScenario({ ...scenario, probes: scenario.probes.filter((p) => p.id !== id) })
        setNote(`Probe ${id} removed`)
      } else if (scenario.gateways.length > 1) {
        setScenario({ ...scenario, gateways: scenario.gateways.filter((g) => g.id !== id) })
        setNote(`Gateway ${id} removed`)
      } else setNote('Keep at least one gateway')
    },
    alertStep(id: number, step: 'checking' | AlertOutcome | 'reopen') {
      sim?.setAlert(id, step)
      const msg = { checking: 'Team sent to check', found: 'Closed: survivor found', false: 'Closed: false alarm', nothing: 'Closed: nothing heard, still watching', reopen: 'Alert reopened' }
      setNote(`Probe ${id}: ${msg[step]}`)
    },
    fastReports(id: number) {
      sim?.requestConfig(id, { ...DEFAULT_SETTINGS, reportIntervalS: 10 }, 10)
      setNote(`Probe ${id}: CONFIG waiting for its next packet`)
    },
    normalReports(id: number) {
      sim?.requestConfig(id, { ...DEFAULT_SETTINGS }, 0)
      setNote(`Probe ${id}: back to normal, CONFIG waiting for its next packet`)
    },
    silence(on: boolean) {
      if (!sim) return
      if (on) {
        sim.startSilence()
        setNote('Silence: machines off for 5 min, rescuers call out and listen')
      } else {
        sim.stopSilence()
        setNote('Silence ended')
      }
    },
    async copyCsv() {
      if (!sim) return
      try {
        await navigator.clipboard.writeText(packetsToCsv(sim.log))
        setNote(`Copied ${sim.log.length} packets as CSV`)
      } catch {
        setNote('The browser blocked the copy')
      }
    },
    downloadCsv() {
      if (!sim || !scenario) return
      const url = URL.createObjectURL(new Blob([packetsToCsv(sim.log)], { type: 'text/csv' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `probe-kit-seed${scenario.seed}-sf${scenario.sf}.csv`
      a.click()
      URL.revokeObjectURL(url)
    },
  }

  return {
    site,
    error,
    scenario,
    sim,
    frame,
    draft,
    setDraft,
    playing,
    setPlaying,
    speed,
    setSpeed,
    showSurvivors,
    setShowSurvivors,
    showLinks,
    setShowLinks,
    tool,
    setTool,
    selected,
    setSelected,
    focus,
    note,
    setNote,
    actions,
  }
}

export type SimState = ReturnType<typeof useSimulator>
