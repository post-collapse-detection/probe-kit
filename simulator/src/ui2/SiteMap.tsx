import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Simulation, RxOutcome } from '../engine/sim'
import { Grade, ringArea, pointInRing, type Site } from './site'
import { makeRng } from '../engine/rng'
import type { Tool } from './useSimulator'
import { ICONS } from './icons'

export type Skin = 'sartopo' | 'atak'

// metres <-> lat/lng, same projection the build script used
const KY = 110540
const kx = (site: Site) => 111320 * Math.cos((site.center[1] * Math.PI) / 180)
export const toLL = (site: Site, x: number, y: number): L.LatLngExpression => [site.center[1] + y / KY, site.center[0] + x / kx(site)]
export const toM = (site: Site, ll: L.LatLng): [number, number] => [(ll.lng - site.center[0]) * kx(site), (ll.lat - site.center[1]) * KY]

interface Palette {
  ground: string
  water: string
  roadCase: [string, string, string]
  roadFill: [string, string, string]
  roadWidthM: [number, number, number]
  bld: Record<number, { fill: string; fillOpacity: number; color: string; weight: number }>
  link: { ok: string; weak: string; collision: string; busy: string }
}

const PALETTES: Record<Skin, Palette> = {
  // OpenStreetMap-style cartography with the Copernicus damage colours
  sartopo: {
    ground: '#f2efe9',
    water: '#aad3df',
    roadCase: ['#c9965f', '#cfc6b8', 'transparent'],
    roadFill: ['#fcd6a4', '#ffffff', '#b88d6e'],
    roadWidthM: [13, 8, 2],
    bld: {
      [Grade.DESTROYED]: { fill: '#d7301f', fillOpacity: 0.75, color: '#990000', weight: 1 },
      [Grade.DAMAGED]: { fill: '#fc8d59', fillOpacity: 0.7, color: '#d7301f', weight: 0.8 },
      [Grade.POSSIBLY]: { fill: '#ffef8a', fillOpacity: 0.8, color: '#c9a800', weight: 0.8 },
      [Grade.NONE]: { fill: '#d9d0c9', fillOpacity: 1, color: '#c4b6ab', weight: 0.6 },
      [Grade.NOT_ANALYSED]: { fill: '#d9d0c9', fillOpacity: 1, color: '#c4b6ab', weight: 0.6 },
    },
    link: { ok: '#2b7bb9', weak: '#b07d10', collision: '#d7301f', busy: '#d7301f' },
  },
  // ATAK-like night street map
  atak: {
    ground: '#262a2e',
    water: '#1e3b52',
    roadCase: ['#262a2e', '#262a2e', 'transparent'],
    roadFill: ['#6b7077', '#454a50', '#3c4146'],
    roadWidthM: [12, 7, 2],
    bld: {
      [Grade.DESTROYED]: { fill: '#e53935', fillOpacity: 0.55, color: '#ff5252', weight: 1.2 },
      [Grade.DAMAGED]: { fill: '#fb8c00', fillOpacity: 0.35, color: '#ffa726', weight: 1 },
      [Grade.POSSIBLY]: { fill: '#3a3e43', fillOpacity: 1, color: '#fdd835', weight: 1 },
      [Grade.NONE]: { fill: '#353a3f', fillOpacity: 1, color: '#43484e', weight: 0.6 },
      [Grade.NOT_ANALYSED]: { fill: '#353a3f', fillOpacity: 1, color: '#43484e', weight: 0.6 },
    },
    link: { ok: '#4fc3f7', weak: '#ffd54f', collision: '#ff5252', busy: '#ff5252' },
  },
}

interface Props {
  skin: Skin
  site: Site
  sim: Simulation
  frame: number
  showSurvivors: boolean
  showLinks: boolean
  tool: Tool
  selected: number | null
  focus: { x: number; y: number; n: number } | null
  onSelect: (id: number | null) => void
  onAdd: (kind: 'probe' | 'gateway', x: number, y: number) => void
  onMove: (kind: 'probe' | 'gateway', id: number, x: number, y: number) => void
  onRemove: (kind: 'probe' | 'gateway', id: number) => void
  onCursor?: (ll: L.LatLng | null) => void
  zoomPosition?: L.ControlPosition
  // packets to draw as links; defaults to the simulation's own log
  links?: { probeId: number; t: number; rx: { gw: number; outcome: RxOutcome }[] }[]
  // fixed extra markers (phones, tapper, alternative gateway spot)
  extras?: { key: string; x: number; y: number; html: string; cls: string; size: [number, number] }[]
  maxZoom?: number
  // range rings around a point, like ATAK's range circles
  rings?: { x: number; y: number; r: number; label: string }[]
  // optional photo basemap (Copernicus map cut to the site)
  imagery?: { url: string; bounds: [[number, number], [number, number]]; attribution: string }
  basemap?: 'streets' | 'imagery'
}

const pxPerMetre = (map: L.Map) => {
  const c = map.getCenter()
  const p1 = map.latLngToContainerPoint(c)
  const p2 = map.latLngToContainerPoint([c.lat, c.lng + 100 / (111320 * Math.cos((c.lat * Math.PI) / 180))])
  return Math.abs(p2.x - p1.x) / 100
}

function probeIcon(skin: Skin, id: number, cls: string, score: number | null) {
  if (skin === 'sartopo') {
    return L.divIcon({
      className: `st-probe ${cls}`,
      html: `<span class="st-dot"></span><span class="st-lbl">${id}${score != null ? ` <b>${score}</b>` : ''}</span>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    })
  }
  return L.divIcon({
    className: `ak-probe ${cls}`,
    html: `<span class="ak-sym"><svg viewBox="0 -960 960 960" width="14" height="14"><path d="${ICONS.sensors}"/></svg></span><span class="ak-lbl">${id}${score != null ? ` · ${score}` : ''}</span>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  })
}

function gatewayIcon(skin: Skin, id: number) {
  if (skin === 'sartopo') {
    return L.divIcon({
      className: 'st-gw',
      html: `<span class="st-sq"></span><span class="st-lbl">GW${id}</span>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    })
  }
  return L.divIcon({
    className: 'ak-gw',
    html: `<span class="ak-gwi"><svg viewBox="0 -960 960 960"><path d="${ICONS.cell_tower}"/></svg></span><span class="ak-lbl">GW${id}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
}

export function SiteMap(p: Props) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const roads = useRef<L.Polyline[][]>([[], []])
  const rivers = useRef<{ line: L.Polyline; w: number }[]>([])
  const dyn = useRef<L.LayerGroup | null>(null)
  const markers = useRef(new Map<string, { m: L.Marker; key: string }>())
  const labels = useRef<L.LayerGroup | null>(null)
  const baseLayers = useRef<L.LayerGroup | null>(null)
  const imageLayer = useRef<L.ImageOverlay | null>(null)
  const baseRenderer = useRef<L.Canvas | null>(null)
  const cbs = useRef(p)
  cbs.current = p
  const pal = PALETTES[p.skin]

  // build the map and the static layers once
  useEffect(() => {
    const { site } = p
    const m = L.map(el.current!, {
      zoomControl: false,
      attributionControl: true,
      minZoom: 14,
      maxZoom: p.maxZoom ?? 20,
      zoomSnap: 0.25,
      preferCanvas: false,
    })
    map.current = m
    L.control.zoom({ position: p.zoomPosition ?? 'topleft' }).addTo(m)
    L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 140 }).addTo(m)
    m.attributionControl.setPrefix(false)
    for (const s of site.source) m.attributionControl.addAttribution(s)

    const base = L.canvas({ padding: 0.3 })
    const baseGroup = L.layerGroup().addTo(m)
    baseLayers.current = baseGroup
    baseRenderer.current = base
    if (p.imagery) imageLayer.current = L.imageOverlay(p.imagery.url, p.imagery.bounds, { interactive: false, attribution: p.imagery.attribution })
    for (const w of site.water) {
      const ll: L.LatLngExpression[] = []
      for (let i = 0; i < w.r.length; i += 2) ll.push(toLL(site, w.r[i], w.r[i + 1]))
      if (w.a) L.polygon(ll, { renderer: base, stroke: false, fillColor: pal.water, fillOpacity: 1, interactive: false }).addTo(baseGroup)
      else rivers.current.push({ line: L.polyline(ll, { renderer: base, color: pal.water, lineCap: 'round', interactive: false }).addTo(baseGroup), w: w.w ?? 6 })
    }
    const casing: L.Polyline[] = []
    const fill: L.Polyline[] = []
    for (const k of [2, 1, 0] as const) {
      for (const r of site.roads) {
        if (r.k !== k) continue
        const ll: L.LatLngExpression[] = []
        for (let i = 0; i < r.r.length; i += 2) ll.push(toLL(site, r.r[i], r.r[i + 1]))
        if (k !== 2) casing.push(L.polyline(ll, { renderer: base, color: pal.roadCase[k], interactive: false }).addTo(baseGroup))
        const f = L.polyline(ll, { renderer: base, color: pal.roadFill[k], interactive: false, dashArray: k === 2 ? '3 4' : undefined })
        ;(f as L.Polyline & { _k?: number })._k = k
        fill.push(f)
      }
    }
    for (const f of fill) f.addTo(baseGroup)
    roads.current = [casing, fill]
    // soft shadow to the south-east so blocks read as standing structures
    for (const b of site.buildings) {
      if (b.g === Grade.DESTROYED) continue // collapsed: no height left
      const sh: L.LatLngExpression[] = []
      for (let i = 0; i < b.r.length; i += 2) sh.push(toLL(site, b.r[i] + 2.2, b.r[i + 1] - 2.2))
      L.polygon(sh, { renderer: base, stroke: false, fillColor: '#15171a', fillOpacity: 0.55, interactive: false }).addTo(baseGroup)
    }
    const rng = makeRng(17)
    for (const b of site.buildings) {
      const ll: L.LatLngExpression[] = []
      for (let i = 0; i < b.r.length; i += 2) ll.push(toLL(site, b.r[i], b.r[i + 1]))
      const s = pal.bld[b.g] ?? pal.bld[Grade.NONE]
      L.polygon(ll, { renderer: base, fillColor: s.fill, fillOpacity: s.fillOpacity, color: s.color, weight: s.weight, interactive: false }).addTo(baseGroup)
      if (b.g === Grade.DESTROYED && ringArea(b.r) > 200) {
        // scattered debris inside collapsed blocks (not on tiny shapes like the test pile)
        const xs = b.r.filter((_, i) => i % 2 === 0)
        const ys = b.r.filter((_, i) => i % 2 === 1)
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
        const n = Math.min(70, Math.round(ringArea(b.r) / 40))
        for (let i = 0; i < n; i++) {
          const cx = x0 + rng() * (x1 - x0)
          const cy = y0 + rng() * (y1 - y0)
          if (!pointInRing(cx, cy, b.r)) continue
          const sz = 0.8 + rng() * 2.2
          const a = rng() * Math.PI
          const pts: L.LatLngExpression[] = []
          for (let k = 0; k < 4; k++) {
            const t = a + (k * Math.PI) / 2 + (rng() - 0.5) * 0.6
            const r = sz * (0.6 + rng() * 0.5)
            pts.push(toLL(site, cx + Math.cos(t) * r, cy + Math.sin(t) * r))
          }
          L.polygon(pts, { renderer: base, stroke: false, fillColor: rng() < 0.5 ? '#c9bfb2' : '#8f857a', fillOpacity: 0.55, interactive: false }).addTo(baseGroup)
        }
      }
    }

    for (const ring of p.rings ?? []) {
      L.circle(toLL(site, ring.x, ring.y), { radius: ring.r, color: '#9fd3ff', weight: 1, opacity: 0.6, dashArray: '6 6', fill: false, interactive: false }).addTo(m)
      L.marker(toLL(site, ring.x, ring.y + ring.r), {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({ className: 'ring-lbl', html: `<span>${ring.label}</span>`, iconSize: [0, 0] }),
      }).addTo(m)
    }

    labels.current = L.layerGroup()
    for (const l of site.labels) {
      const deg = (-(l.a ?? 0) * 180) / Math.PI
      L.marker(toLL(site, l.x, l.y), {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: `street-lbl ${l.k === 'water' ? 'water' : ''}`,
          html: `<span style="transform:translate(-50%,-50%) rotate(${deg}deg)">${l.t.replace(/[<>&]/g, '')}</span>`,
          iconSize: [0, 0],
        }),
      }).addTo(labels.current)
    }

    dyn.current = L.layerGroup().addTo(m)

    const widths = () => {
      const ppm = pxPerMetre(m)
      const [cs, fs] = roads.current
      for (const c of cs) {
        const w = c.options.color === pal.roadCase[0] ? pal.roadWidthM[0] : pal.roadWidthM[1]
        c.setStyle({ weight: Math.max(1.5, w * ppm + 2) })
      }
      for (const f of fs) {
        const k = (f as L.Polyline & { _k?: number })._k ?? 1
        f.setStyle({ weight: k === 2 ? 1 : Math.max(1, pal.roadWidthM[k] * ppm) })
      }
      for (const r of rivers.current) r.line.setStyle({ weight: Math.max(2, r.w * ppm) })
      if (m.getZoom() >= 16.75) labels.current!.addTo(m)
      else labels.current!.remove()
      // probe labels only once they have room
      m.getContainer().classList.toggle('far', m.getZoom() < 16.5)
    }
    m.on('zoomend', widths)
    m.on('click', (e: L.LeafletMouseEvent) => {
      const c = cbs.current
      if (c.tool === 'none') c.onSelect(null)
      else {
        const [x, y] = toM(site, e.latlng)
        c.onAdd(c.tool, x, y)
      }
    })
    m.on('mousemove', (e: L.LeafletMouseEvent) => cbs.current.onCursor?.(e.latlng))
    m.on('mouseout', () => cbs.current.onCursor?.(null))

    // start on the probes
    const pts = [...p.sim.scenario.probes, ...p.sim.scenario.gateways, ...(p.extras ?? [])]
    const fit = () => {
      m.invalidateSize()
      if (pts.length) m.fitBounds(L.latLngBounds(pts.map((q) => toLL(site, q.x, q.y))), { padding: [40, 40] })
      else m.setView(toLL(site, 0, 0), 16)
      widths()
    }
    fit()
    // the container may not have its final size on the first frame
    requestAnimationFrame(fit)

    return () => {
      m.remove()
      map.current = null
      markers.current.clear()
    }
    // the map is built once per site and skin
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.site, p.skin])

  // switch between our street drawing and the Copernicus photo map
  useEffect(() => {
    const m = map.current
    if (!m || !baseLayers.current) return
    const photo = p.basemap === 'imagery' && imageLayer.current
    if (photo) {
      baseLayers.current.remove()
      baseRenderer.current?.remove() // drop the empty canvas too, so it can't cover the photo
      imageLayer.current!.addTo(m)
    } else {
      imageLayer.current?.remove()
      baseLayers.current.addTo(m)
    }
  }, [p.basemap, p.site, p.skin])

  useEffect(() => {
    if (p.focus && map.current) map.current.setView(toLL(p.site, p.focus.x, p.focus.y), Math.max(map.current.getZoom(), 18))
  }, [p.focus, p.site])

  // dynamic layer: markers updated in place, links redrawn
  useEffect(() => {
    const m = map.current
    const g = dyn.current
    if (!m || !g) return
    const { sim, site, skin } = p
    const views = sim.probeViews()
    const seen = new Set<string>()
    const draggable = p.tool !== 'none'

    const upsert = (key: string, ll: L.LatLngExpression, iconKey: string, icon: () => L.DivIcon, kind: 'probe' | 'gateway', id: number, z: number) => {
      seen.add(key)
      const have = markers.current.get(key)
      if (have) {
        // leave a marker alone while someone is dragging it
        if ((have.m as L.Marker & { _held?: boolean })._held) return
        have.m.setLatLng(ll)
        if (have.key !== iconKey) {
          have.m.setIcon(icon())
          have.key = iconKey
        }
        have.m.setZIndexOffset(z)
        if (draggable && !key.startsWith('s')) have.m.dragging?.enable()
        else have.m.dragging?.disable()
        return
      }
      const isSurvivor = key.startsWith('s')
      const mk = L.marker(ll, { icon: icon(), draggable: draggable && !isSurvivor, zIndexOffset: z, keyboard: false, interactive: !isSurvivor })
      mk.on('click', () => {
        if (kind === 'probe') cbs.current.onSelect(id)
      })
      mk.on('dragstart', () => {
        ;(mk as L.Marker & { _held?: boolean })._held = true
      })
      mk.on('dragend', () => {
        ;(mk as L.Marker & { _held?: boolean })._held = false
        const [x, y] = toM(site, mk.getLatLng())
        cbs.current.onMove(kind, id, x, y)
      })
      mk.on('contextmenu', (e) => {
        L.DomEvent.preventDefault(e.originalEvent)
        if (cbs.current.tool !== 'none') cbs.current.onRemove(kind, id)
      })
      mk.addTo(m)
      markers.current.set(key, { m: mk, key: iconKey })
    }

    for (const v of views) {
      const al = sim.alerts.get(v.id)
      const st = !al ? '' : al.status === 'checking' ? 'checking' : al.status === 'closed' && al.outcome === 'found' ? 'found' : ''
      const cls = [v.inAlert && st !== 'found' ? 'alert' : '', st, v.silent ? 'silent' : '', v.id === p.selected ? 'sel' : ''].join(' ')
      const score = v.inAlert ? v.score : null
      upsert(`p${v.id}`, toLL(site, v.x, v.y), `${cls}|${score}`, () => probeIcon(skin, v.id, cls, score), 'probe', v.id, v.inAlert ? 1000 : 0)
    }
    for (const gw of sim.scenario.gateways) upsert(`g${gw.id}`, toLL(site, gw.x, gw.y), 'gw', () => gatewayIcon(skin, gw.id), 'gateway', gw.id, 500)
    if (p.showSurvivors) {
      for (const s of sim.survivors) {
        const active = s.conscious && (s.tapping || s.calling)
        upsert(
          `s${s.id}`,
          toLL(site, s.x, s.y),
          `${active}`,
          () => L.divIcon({ className: `surv ${skin} ${active ? 'active' : ''} ${s.conscious ? '' : 'still'}`, html: '<span></span>', iconSize: [16, 16], iconAnchor: [8, 8] }),
          'probe',
          -s.id,
          -100,
        )
      }
    }
    for (const e of p.extras ?? []) {
      seen.add(`x${e.key}`)
      if (!markers.current.has(`x${e.key}`)) {
        const mk = L.marker(toLL(site, e.x, e.y), {
          interactive: false,
          keyboard: false,
          zIndexOffset: 200,
          icon: L.divIcon({ className: e.cls, html: e.html, iconSize: e.size, iconAnchor: [e.size[0] / 2, e.size[1] / 2] }),
        }).addTo(m)
        markers.current.set(`x${e.key}`, { m: mk, key: e.html })
      } else {
        const have = markers.current.get(`x${e.key}`)!
        have.m.setLatLng(toLL(site, e.x, e.y))
        if (have.key !== e.html) {
          have.m.setIcon(L.divIcon({ className: e.cls, html: e.html, iconSize: e.size, iconAnchor: [e.size[0] / 2, e.size[1] / 2] }))
          have.key = e.html
        }
      }
    }
    for (const [key, v] of markers.current) {
      if (!seen.has(key)) {
        v.m.remove()
        markers.current.delete(key)
      }
    }

    g.clearLayers()
    if (p.showLinks) {
      const pos = new Map(sim.scenario.probes.map((q) => [q.id, q]))
      const gws = new Map(sim.scenario.gateways.map((q) => [q.id, q]))
      const src = p.links ?? sim.log
      for (let i = src.length - 1; i >= 0; i--) {
        const pk = src[i]
        const age = sim.t - pk.t
        if (age > 6) break
        const a = pos.get(pk.probeId)
        if (!a) continue
        for (const rx of pk.rx) {
          const b = gws.get(rx.gw)
          if (!b) continue
          const line = [toLL(site, a.x, a.y), toLL(site, b.x, b.y)]
          const fade = Math.max(0.3, 0.95 * (1 - age / 6))
          // dark edge under every link so it still reads on red/orange/yellow blocks
          L.polyline(line, { color: '#000', weight: 4.5, opacity: fade * 0.75, interactive: false }).addTo(g)
          // downlinks (ACK / CONFIG back to the probe) are white
          const down = 'dir' in pk && pk.dir === 'down'
          L.polyline(line, {
            color: down && rx.outcome === 'ok' ? '#ffffff' : pal.link[rx.outcome],
            weight: down ? 1.5 : 2,
            opacity: fade,
            dashArray: rx.outcome === 'ok' ? undefined : rx.outcome === 'weak' ? '7 4' : '1.5 4',
            interactive: false,
          }).addTo(g)
        }
      }
    }
  })

  return <div ref={el} className={`sitemap ${p.skin} tool-${p.tool}`} style={{ background: pal.ground }} />
}
