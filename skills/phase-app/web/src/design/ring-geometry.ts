// The ring's geometry: the same numbers as scripts/automation/brand_assets.py (DIAL and ICON), which
// are the landing page's dial (overrides/home.html). tests/automation/test_brand_assets.py reads this
// file and fails when a number here leaves the generator's; ring-geometry.test.ts draws the mark
// with these functions and compares it with docs/assets/brand/neuroflow-mark.svg.

/** Phase dots on the ring; the first sits at the top. */
export const PHASES = 19
/** Ticks: every fourth (the long one) lines up with a dot. */
export const TICKS = PHASES * 4
/** Ink opacities of the brand images. */
export const TICK_ALPHA = 0.18
export const RING_ALPHA = 0.5
export const DOT_ALPHA = 0.53

export interface Ring {
  box: number
  r: number
  ringW: number
  dotR: number
  topR: number
  tickIn: number
  tickMinor: number
  tickMajor: number
  tickW: number
  ticks: boolean
}

/** The landing page's dial: the mark, the lockups and the social card. */
export const DIAL: Ring = {
  box: 440, r: 176, ringW: 1.25, dotR: 4, topR: 4,
  tickIn: 196, tickMinor: 200, tickMajor: 204, tickW: 1, ticks: true,
}

/** The square icons: the same ring drawn heavier, so that it holds from 512 px down to about 48 px. */
export const ICON: Ring = {
  box: 512, r: 172, ringW: 5, dotR: 10, topR: 16,
  tickIn: 200, tickMinor: 207, tickMajor: 216, tickW: 3, ticks: true,
}

/**
 * The app's small rings (the mini ring on project cards, the sync ring): the ICON ring at the same
 * radius, its dots and line heavier again, so they read at 22 to 64 px. Dots sit where ICON's sit.
 */
export const MINI: Ring = { ...ICON, ringW: 10, dotR: 24, topR: 36 }

/** The favicon: the ring reduced for 16-32 px (brand_assets.favicon_body), in a 64-unit box. */
export const FAVICON = { box: 64, cx: 32, cy: 33, r: 19, ringW: 4, ringAlpha: 0.6, topCx: 32, topCy: 14, topR: 6 } as const

/** A coordinate with at most `digits` decimals and no trailing zeros (brand_assets.num). */
export function num(value: number, digits = 1): string {
  const text = value.toFixed(digits).replace(/0+$/, '').replace(/\.$/, '')
  return text === '-0' || text === '' ? '0' : text
}

/** A point on a circle round the box centre, `turn` (0..1) of the way clockwise from 12 o'clock. */
export function at(ring: Ring, radius: number, turn: number, dy = 0): [number, number] {
  const angle = 2 * Math.PI * turn
  const centre = ring.box / 2
  return [centre + radius * Math.sin(angle), centre + dy - radius * Math.cos(angle)]
}

/** The 76 ticks as one path (brand_assets.ring_parts). */
export function tickPath(ring: Ring, dy = 0): string {
  const parts: string[] = []
  for (let j = 0; j < TICKS; j++) {
    const [x0, y0] = at(ring, ring.tickIn, j / TICKS, dy)
    const [x1, y1] = at(ring, j % 4 === 0 ? ring.tickMajor : ring.tickMinor, j / TICKS, dy)
    parts.push(`M${num(x0)} ${num(y0)}L${num(x1)} ${num(y1)}`)
  }
  return parts.join('')
}

/**
 * The ring as arcs that stop at the dots, so a see-through dot never doubles up with the ring
 * (brand_assets.ring_arcs). `count` dots; the first one's gap is `topR`.
 */
export function ringArcs(ring: Ring, dy = 0, count = PHASES): string {
  const gap = [ring.topR, ...Array(count - 1).fill(ring.dotR)] as number[]
  const turn = 2 * Math.PI * ring.r
  const arcs: string[] = []
  for (let k = 0; k < count; k++) {
    const [x0, y0] = at(ring, ring.r, k / count + gap[k]! / turn, dy)
    const [x1, y1] = at(ring, ring.r, (k + 1) / count - gap[(k + 1) % count]! / turn, dy)
    arcs.push(`M${num(x0, 2)} ${num(y0, 2)}A${num(ring.r)} ${num(ring.r)} 0 0 1 ${num(x1, 2)} ${num(y1, 2)}`)
  }
  return arcs.join('')
}

/** The centre of dot `k` of `count`. */
export function dot(ring: Ring, k: number, count = PHASES, dy = 0): [number, number] {
  return at(ring, ring.r, k / count, dy)
}

/** Degrees that turn the ring so that dot `k` of `count` sits at the top. */
export function turnToTop(k: number, count = PHASES): number {
  return -(360 * k) / count
}

/** The shortest rotation from `from` degrees to a rotation equal to `to` modulo 360. */
export function nearestTurn(from: number, to: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180
  return from + delta
}
