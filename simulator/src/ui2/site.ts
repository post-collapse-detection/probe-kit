// Site map data, prepared by tools/build_site.py from the Copernicus EMS
// grading package (its base layers come from OpenStreetMap).
// Copernicus maps building blocks, so one footprint is often a whole block. Coordinates are metres from
// the site centre (x east, y north), rings stored flat: [x0, y0, x1, y1, ...].

export const Grade = {
  DESTROYED: 1,
  DAMAGED: 2,
  POSSIBLY: 3,
  NONE: 4,
  NOT_ANALYSED: 5,
} as const

export interface Building {
  g: number
  r: number[]
}

export interface Road {
  k: 0 | 1 | 2 // 0 main, 1 local, 2 path/track
  r: number[]
}

export interface Water {
  a: boolean // area (true) or line
  r: number[]
  w?: number // line width in metres (rivers)
}

export interface Label {
  t: string
  x: number
  y: number
  a?: number // rotation, radians
  k?: 'street' | 'place' | 'water'
}

export interface Site {
  name: string
  center: [number, number] // lon, lat
  bbox: [number, number, number, number] // metres
  source: string[] // attribution lines
  buildings: Building[]
  roads: Road[]
  water: Water[]
  labels: Label[]
}

export function centroid(r: number[]): [number, number] {
  let x = 0
  let y = 0
  const n = r.length / 2
  for (let i = 0; i < r.length; i += 2) {
    x += r[i]
    y += r[i + 1]
  }
  return [x / n, y / n]
}

export function ringArea(r: number[]): number {
  let a = 0
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1]
  return Math.abs(a) / 2
}

export function pointInRing(x: number, y: number, r: number[]): boolean {
  let inside = false
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i]
    const yi = r[i + 1]
    const xj = r[j]
    const yj = r[j + 1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

export async function loadSite(url = './data/antakya.json'): Promise<Site> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Could not load the site map (${res.status})`)
  return res.json()
}
