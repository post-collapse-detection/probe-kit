import { useEffect, useRef, useState, useCallback } from 'react'
import type { Simulation, ProbeView } from '../engine/sim'
import { CLASSES, CLASS_NONE, SCORE_WARMUP } from '../engine/format'
import { Grade, type Site } from './site'
import { T } from './theme'

export type EditTool = 'none' | 'probe' | 'gateway'

interface Props {
  site: Site
  sim: Simulation
  frame: number // bumps every animation frame so the dynamic layer redraws
  showSurvivors: boolean
  showLinks: boolean
  tool: EditTool
  selected: number | null
  onSelect: (probeId: number | null) => void
  onAdd: (kind: 'probe' | 'gateway', x: number, y: number) => void
  onMove: (kind: 'probe' | 'gateway', id: number, x: number, y: number) => void
  onRemove: (kind: 'probe' | 'gateway', id: number) => void
  focus: { x: number; y: number; n: number } | null
}

interface View {
  cx: number // world point at screen centre
  cy: number
  s: number // pixels per metre
}

const PLACEMENT_LABEL: Record<string, string> = {
  surface: 'on the surface',
  'inside-thin': 'inside thin rubble',
  'inside-thick': 'inside thick rubble',
  pole: 'on the pole',
}

function hatch(): CanvasPattern | null {
  const c = document.createElement('canvas')
  c.width = c.height = 7
  const g = c.getContext('2d')!
  g.strokeStyle = 'rgba(200,71,61,0.55)'
  g.lineWidth = 1
  g.beginPath()
  g.moveTo(0, 7)
  g.lineTo(7, 0)
  g.stroke()
  return g.createPattern(c, 'repeat')
}

export function MapView(props: Props) {
  const { site, sim, frame, showSurvivors, showLinks, tool, selected, onSelect, onAdd, onMove, onRemove, focus } = props
  const wrap = useRef<HTMLDivElement>(null)
  const baseRef = useRef<HTMLCanvasElement>(null)
  const topRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ w: 800, h: 600 })
  const [view, setView] = useState<View>(() => ({ cx: 0, cy: 0, s: 1.4 }))
  const [hover, setHover] = useState<{ x: number; y: number; probe?: ProbeView; gw?: number } | null>(null)
  const drag = useRef<{ mode: 'pan' | 'move'; kind?: 'probe' | 'gateway'; id?: number; sx: number; sy: number; v: View; moved: boolean } | null>(null)
  const pattern = useRef<CanvasPattern | null>(null)
  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1

  // size tracking
  useEffect(() => {
    const el = wrap.current!
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // fit to the probe area on first load
  useEffect(() => {
    const ps = sim.scenario.probes
    if (!ps.length) return
    const xs = ps.map((p) => p.x)
    const ys = ps.map((p) => p.y)
    const minx = Math.min(...xs) - 60
    const maxx = Math.max(...xs) + 60
    const miny = Math.min(...ys) - 60
    const maxy = Math.max(...ys) + 60
    const s = Math.min(size.w / (maxx - minx), size.h / (maxy - miny))
    setView({ cx: (minx + maxx) / 2, cy: (miny + maxy) / 2, s: Math.max(0.6, Math.min(s, 6)) })
    // only when the site changes, not on every resize
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [site])

  useEffect(() => {
    if (focus) setView((v) => ({ ...v, cx: focus.x, cy: focus.y, s: Math.max(v.s, 3) }))
  }, [focus])

  const toScreen = useCallback(
    (x: number, y: number): [number, number] => [size.w / 2 + (x - view.cx) * view.s, size.h / 2 - (y - view.cy) * view.s],
    [size, view],
  )
  const toWorld = useCallback(
    (sx: number, sy: number): [number, number] => [view.cx + (sx - size.w / 2) / view.s, view.cy - (sy - size.h / 2) / view.s],
    [size, view],
  )

  // ---- base map (only when the view changes)
  useEffect(() => {
    const cv = baseRef.current!
    cv.width = size.w * dpr
    cv.height = size.h * dpr
    const g = cv.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!pattern.current) pattern.current = hatch()
    g.fillStyle = T.ground
    g.fillRect(0, 0, size.w, size.h)

    const path = (r: number[], close: boolean) => {
      g.beginPath()
      for (let i = 0; i < r.length; i += 2) {
        const [sx, sy] = toScreen(r[i], r[i + 1])
        if (i === 0) g.moveTo(sx, sy)
        else g.lineTo(sx, sy)
      }
      if (close) g.closePath()
    }

    for (const w of site.water) {
      path(w.r, w.a)
      if (w.a) {
        g.fillStyle = T.water
        g.fill()
      } else {
        g.strokeStyle = T.waterLine
        g.lineWidth = Math.max(1.5, (w.w ?? 6) * view.s)
        g.stroke()
      }
    }

    g.lineCap = 'round'
    g.lineJoin = 'round'
    for (const k of [2, 1, 0] as const) {
      g.strokeStyle = k === 0 ? T.roadMain : k === 1 ? T.roadLocal : T.roadPath
      g.lineWidth = k === 0 ? Math.max(2, 11 * view.s) : k === 1 ? Math.max(1.2, 6 * view.s) : 1
      g.setLineDash(k === 2 ? [3, 3] : [])
      for (const r of site.roads) {
        if (r.k !== k) continue
        path(r.r, false)
        g.stroke()
      }
    }
    g.setLineDash([])

    const thin = view.s < 1.2 ? 0.5 : 0.8
    for (const b of site.buildings) {
      path(b.r, true)
      if (b.g === Grade.DESTROYED) {
        g.fillStyle = 'rgba(200,71,61,0.16)'
        g.fill()
        if (pattern.current) {
          g.fillStyle = pattern.current
          g.fill()
        }
        g.strokeStyle = T.destroyed
        g.lineWidth = 1
      } else if (b.g === Grade.DAMAGED) {
        g.fillStyle = 'rgba(201,138,62,0.10)'
        g.fill()
        g.strokeStyle = T.damaged
        g.lineWidth = thin
      } else if (b.g === Grade.POSSIBLY) {
        g.fillStyle = T.bldFill
        g.fill()
        g.strokeStyle = T.possibly
        g.lineWidth = thin
      } else {
        g.fillStyle = T.bldFill
        g.fill()
        g.strokeStyle = T.bldLine
        g.lineWidth = thin
      }
      g.stroke()
    }

    if (view.s > 1.6) {
      g.font = '400 11px "IBM Plex Sans", system-ui, sans-serif'
      g.textAlign = 'center'
      g.textBaseline = 'middle'
      for (const l of site.labels) {
        const [sx, sy] = toScreen(l.x, l.y)
        if (sx < -100 || sy < -20 || sx > size.w + 100 || sy > size.h + 20) continue
        g.save()
        g.translate(sx, sy)
        g.rotate(-(l.a ?? 0))
        g.fillStyle = l.k === 'water' ? '#4f7393' : T.label
        g.fillText(l.t, 0, 0)
        g.restore()
      }
    }
  }, [site, size, view, dpr, toScreen])

  // ---- dynamic layer, every frame
  useEffect(() => {
    const cv = topRef.current!
    if (cv.width !== size.w * dpr || cv.height !== size.h * dpr) {
      cv.width = size.w * dpr
      cv.height = size.h * dpr
    }
    const g = cv.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, size.w, size.h)
    const gws = sim.scenario.gateways
    const gwPos = new Map(gws.map((gw) => [gw.id, toScreen(gw.x, gw.y)]))
    const probes = sim.probeViews()
    const probePos = new Map(probes.map((p) => [p.id, toScreen(p.x, p.y)]))

    if (showLinks) {
      const now = sim.t
      for (let i = sim.log.length - 1; i >= 0; i--) {
        const pk = sim.log[i]
        const age = now - pk.t
        if (age > 6) break
        const a = Math.max(0, 1 - age / 6)
        const from = probePos.get(pk.probeId)
        if (!from) continue
        for (const rx of pk.rx) {
          const to = gwPos.get(rx.gw)
          if (!to) continue
          g.beginPath()
          g.moveTo(from[0], from[1])
          g.lineTo(to[0], to[1])
          if (rx.outcome === 'ok') {
            g.strokeStyle = T.linkOk + (0.55 * a).toFixed(3) + ')'
            g.setLineDash([])
          } else if (rx.outcome === 'weak') {
            g.strokeStyle = T.linkWeak + (0.6 * a).toFixed(3) + ')'
            g.setLineDash([2, 4])
          } else {
            g.strokeStyle = T.linkLost + (0.7 * a).toFixed(3) + ')'
            g.setLineDash([5, 3])
          }
          g.lineWidth = 1
          g.stroke()
        }
      }
      g.setLineDash([])
    }

    if (showSurvivors) {
      for (const s of sim.survivors) {
        const [sx, sy] = toScreen(s.x, s.y)
        g.strokeStyle = T.survivor
        g.lineWidth = 1.4
        g.beginPath()
        g.moveTo(sx - 4, sy - 4)
        g.lineTo(sx + 4, sy + 4)
        g.moveTo(sx + 4, sy - 4)
        g.lineTo(sx - 4, sy + 4)
        g.stroke()
        if (s.conscious && (s.tapping || s.calling)) {
          g.beginPath()
          g.arc(sx, sy, 9, 0, Math.PI * 2)
          g.setLineDash([2, 2])
          g.stroke()
          g.setLineDash([])
        }
      }
    }

    // gateways
    g.font = '500 10.5px "IBM Plex Mono", ui-monospace, monospace'
    g.textBaseline = 'middle'
    g.textAlign = 'left'
    for (const gw of gws) {
      const [sx, sy] = gwPos.get(gw.id)!
      g.fillStyle = T.ground
      g.strokeStyle = T.gateway
      g.lineWidth = 1.5
      g.fillRect(sx - 6, sy - 6, 12, 12)
      g.strokeRect(sx - 6, sy - 6, 12, 12)
      g.fillStyle = T.gateway
      g.fillRect(sx - 2, sy - 2, 4, 4)
      g.fillText(`GW${gw.id}`, sx + 10, sy)
    }

    // probes; alerts drawn last so they sit on top
    const order = [...probes].sort((a, b) => Number(a.inAlert) - Number(b.inAlert))
    const pulse = (sim.t % 2) / 2
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    for (const p of order) {
      const [sx, sy] = probePos.get(p.id)!
      const col = p.inAlert ? T.alert : p.silent ? T.silent : T.probe
      if (p.inAlert && !reduceMotion) {
        g.beginPath()
        g.arc(sx, sy, 8 + pulse * 10, 0, Math.PI * 2)
        g.strokeStyle = `rgba(255,90,74,${(0.5 * (1 - pulse)).toFixed(3)})`
        g.lineWidth = 1.5
        g.stroke()
      }
      g.beginPath()
      g.arc(sx, sy, p.inAlert ? 6.5 : 5, 0, Math.PI * 2)
      g.fillStyle = p.inAlert ? T.alert : T.ground
      g.fill()
      g.strokeStyle = col
      g.lineWidth = 1.6
      if (p.silent) g.setLineDash([2, 2])
      g.stroke()
      g.setLineDash([])
      if (p.id === selected) {
        g.beginPath()
        g.arc(sx, sy, 11, 0, Math.PI * 2)
        g.strokeStyle = T.ink
        g.lineWidth = 1
        g.stroke()
      }
      if (p.inAlert) {
        const text = `${p.id}  ${p.score}`
        const w = g.measureText(text).width + 10
        g.fillStyle = T.alert
        g.fillRect(sx + 10, sy - 9, w, 18)
        g.fillStyle = '#fff'
        g.fillText(text, sx + 15, sy + 0.5)
      } else if (view.s > 2.2) {
        g.fillStyle = p.silent ? T.silent : T.muted
        g.fillText(String(p.id), sx + 8, sy)
      }
    }
  }, [frame, sim, size, dpr, toScreen, showLinks, showSurvivors, selected, view])

  // ---- interaction
  const hit = (sx: number, sy: number): { kind: 'probe' | 'gateway'; id: number } | null => {
    for (const gw of sim.scenario.gateways) {
      const [x, y] = toScreen(gw.x, gw.y)
      if (Math.abs(sx - x) < 9 && Math.abs(sy - y) < 9) return { kind: 'gateway', id: gw.id }
    }
    let best: { kind: 'probe'; id: number } | null = null
    let bd = 10
    for (const p of sim.scenario.probes) {
      const [x, y] = toScreen(p.x, p.y)
      const d = Math.hypot(sx - x, sy - y)
      if (d < bd) {
        bd = d
        best = { kind: 'probe', id: p.id }
      }
    }
    return best
  }

  const local = (e: React.PointerEvent | React.WheelEvent | React.MouseEvent) => {
    const r = wrap.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top] as const
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const [sx, sy] = local(e)
    const h = hit(sx, sy)
    ;(e.target as Element).setPointerCapture(e.pointerId)
    if (h && tool !== 'none') drag.current = { mode: 'move', kind: h.kind, id: h.id, sx, sy, v: view, moved: false }
    else drag.current = { mode: 'pan', sx, sy, v: view, moved: false }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const [sx, sy] = local(e)
    const d = drag.current
    if (d) {
      if (Math.hypot(sx - d.sx, sy - d.sy) > 3) d.moved = true
      if (d.mode === 'pan' && d.moved) {
        setView({ ...d.v, cx: d.v.cx - (sx - d.sx) / d.v.s, cy: d.v.cy + (sy - d.sy) / d.v.s })
      } else if (d.mode === 'move' && d.moved && d.kind && d.id != null) {
        const [wx, wy] = toWorld(sx, sy)
        onMove(d.kind, d.id, wx, wy)
      }
      return
    }
    const h = hit(sx, sy)
    if (h?.kind === 'probe') setHover({ x: sx, y: sy, probe: sim.probeViews().find((p) => p.id === h.id) })
    else if (h?.kind === 'gateway') setHover({ x: sx, y: sy, gw: h.id })
    else setHover(null)
  }

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d || d.moved) return
    const [sx, sy] = local(e)
    const h = hit(sx, sy)
    if (h?.kind === 'probe') onSelect(h.id)
    else if (!h && tool !== 'none') {
      const [wx, wy] = toWorld(sx, sy)
      onAdd(tool, wx, wy)
    } else if (!h) onSelect(null)
  }

  const onContextMenu = (e: React.MouseEvent) => {
    if (tool === 'none') return
    e.preventDefault()
    const [sx, sy] = local(e)
    const h = hit(sx, sy)
    if (h) onRemove(h.kind, h.id)
  }

  const onWheel = (e: React.WheelEvent) => {
    const [sx, sy] = local(e)
    const [wx, wy] = toWorld(sx, sy)
    const k = Math.exp(-e.deltaY * 0.0015)
    const s = Math.max(0.3, Math.min(14, view.s * k))
    setView({ s, cx: wx - (sx - size.w / 2) / s, cy: wy + (sy - size.h / 2) / s })
  }

  const zoomBy = (k: number) => setView((v) => ({ ...v, s: Math.max(0.3, Math.min(14, v.s * k)) }))

  // scale bar: pick a round length about 90 px long
  const target = 90 / view.s
  const steps = [10, 20, 25, 50, 100, 200, 250, 500, 1000]
  const barM = steps.find((m) => m >= target) ?? 1000
  const barPx = barM * view.s

  const hp = hover?.probe
  return (
    <div
      ref={wrap}
      className={`map tool-${tool}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setHover(null)}
      onWheel={onWheel}
      onContextMenu={onContextMenu}
    >
      <canvas ref={baseRef} style={{ width: size.w, height: size.h }} />
      <canvas ref={topRef} style={{ width: size.w, height: size.h }} />

      <div className="north" aria-hidden>
        <svg width="14" height="22" viewBox="0 0 14 22">
          <path d="M7 1 L12 15 L7 12 L2 15 Z" fill={T.ink} />
        </svg>
        <span>N</span>
      </div>

      <div className="zoom">
        <button type="button" onClick={() => zoomBy(1.4)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out">−</button>
      </div>

      <div className="scalebar" aria-hidden>
        <div style={{ width: barPx }} />
        <span>{barM} m</span>
      </div>

      <div className="attribution">{site.source.join('  ·  ')}</div>

      {hp && (
        <div className="tip" style={{ left: hover!.x + 14, top: hover!.y + 10 }}>
          <div className="tip-title">Probe {hp.id}</div>
          <div>{PLACEMENT_LABEL[hp.placement]}</div>
          <div>
            Score <b>{hp.score === SCORE_WARMUP ? 'warming up' : hp.score}</b>
            {hp.topClass !== CLASS_NONE && <> · {CLASSES[hp.topClass]}</>}
          </div>
          <div>
            Battery {Math.round(hp.battery)}% · airtime {(sim.airtimeUsed(hp.id) / 36).toFixed(2)}% of hour
          </div>
          <div className="muted">
            {hp.lastHeardAt == null ? 'Not heard yet' : `Last heard ${Math.max(0, Math.round(sim.t - hp.lastHeardAt))} s ago`}
          </div>
        </div>
      )}
      {hover?.gw != null && (
        <div className="tip" style={{ left: hover.x + 14, top: hover.y + 10 }}>
          <div className="tip-title">Gateway {hover.gw}</div>
          <div className="muted">Forwards every packet it decodes to the phones</div>
        </div>
      )}
    </div>
  )
}
