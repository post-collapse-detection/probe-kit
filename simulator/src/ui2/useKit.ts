import { useEffect, useMemo, useRef, useState } from 'react'
import { Simulation } from '../engine/sim'
import { FieldTest, kitScenario, yardSite, setupKey, resultsCsv, type Setup, type TestResult } from './kit'
import type { Speed } from './useSimulator'

export function useKit(active: boolean) {
  const [distances, setDistances] = useState<[number, number]>([50, 200])
  const [setup, setSetup] = useState<Setup>({ rubble: 'thick', position: 'inside', distance: 50, sf: 7 })
  const [runId, setRunId] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState<Speed>(10)
  const [frame, setFrame] = useState(0)
  const [test, setTest] = useState<FieldTest | null>(null)
  const [results, setResults] = useState<Map<string, TestResult>>(new Map())
  const [note, setNote] = useState<string | null>(null)

  const site = useMemo(() => yardSite(distances[0], distances[1]), [distances])
  const sim = useMemo(() => new Simulation(kitScenario(setup)), [setup, runId])

  const refs = useRef({ sim, test })
  refs.current = { sim, test }

  useEffect(() => {
    if (!active) return
    let raf = 0
    let last = performance.now()
    let acc = 0
    let lastPaint = 0
    const loop = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000)
      last = now
      if (playing) {
        acc += dt * speed
        const whole = Math.floor(acc)
        if (whole > 0) {
          refs.current.sim.advance(whole)
          refs.current.test?.advance(whole)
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

  // store a finished run once
  useEffect(() => {
    if (test?.done && !results.has(setupKey(test.setup))) {
      setResults((r) => new Map(r).set(setupKey(test.setup), test.result()))
      setNote('Run finished, added to results')
    }
  }, [frame, test, results])

  useEffect(() => {
    if (!note) return
    const id = setTimeout(() => setNote(null), 3500)
    return () => clearTimeout(id)
  }, [note])

  const actions = {
    change(next: Partial<Setup>) {
      setSetup((s) => ({ ...s, ...next }))
      setTest(null)
    },
    setDistance(i: 0 | 1, v: number) {
      const d: [number, number] = [...distances]
      d[i] = Math.max(5, Math.min(2000, Math.round(v) || 5))
      setDistances(d)
      if (setup.distance === distances[i]) setSetup({ ...setup, distance: d[i] })
    },
    run() {
      // a new seed per setup so runs differ like real repeats would
      setTest(new FieldTest(setup, 1000 + results.size * 17 + runId))
      setPlaying(true)
      if (speed < 60) setSpeed(60)
    },
    stop() {
      setTest(null)
    },
    restart() {
      setRunId((r) => r + 1)
      setTest(null)
    },
    async copyResults() {
      try {
        await navigator.clipboard.writeText(resultsCsv([...results.values()]))
        setNote(`Copied ${results.size} result rows`)
      } catch {
        setNote('The browser blocked the copy')
      }
    },
    clearResults() {
      setResults(new Map())
    },
  }

  return { site, sim, setup, distances, test, results, frame, playing, setPlaying, speed, setSpeed, note, actions }
}

export type KitState = ReturnType<typeof useKit>
