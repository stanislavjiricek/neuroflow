// The app's ring is the brand's ring: drawn with ring-geometry.ts, the ticks, arcs and dots equal
// docs/assets/brand/neuroflow-mark.svg, which brand_assets.py makes from the same numbers.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DIAL, ICON, MINI, PHASES, TICKS, at, dot, nearestTurn, num, ringArcs, tickPath, turnToTop } from './ring-geometry'
import { PHASE_IDS } from './phases'

const repo = resolve(__dirname, '../../../../..')
const mark = readFileSync(resolve(repo, 'docs/assets/brand/neuroflow-mark.svg'), 'utf8')

describe('ring geometry', () => {
  it('has nineteen phases and four ticks a phase', () => {
    expect(PHASES).toBe(19)
    expect(TICKS).toBe(76)
    expect(PHASE_IDS).toHaveLength(PHASES)
  })

  it('draws the ticks of the mark', () => {
    const ticks = /<path class="t" d="([^"]+)"/.exec(mark)?.[1]
    expect(ticks).toBe(tickPath(DIAL))
  })

  it('draws the arcs of the mark', () => {
    const arcs = /<path class="r" d="([^"]+)"/.exec(mark)?.[1]
    expect(arcs).toBe(ringArcs(DIAL))
  })

  it('puts the dots where the mark has them, the first at the top', () => {
    const dots = [...mark.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="4"\/>/g)].map(m => `${m[1]} ${m[2]}`)
    const ours = Array.from({ length: PHASES - 1 }, (_, k) => dot(DIAL, k + 1)).map(([x, y]) => `${num(x)} ${num(y)}`)
    expect(dots).toEqual(ours)
    expect(mark).toContain(`<circle class="s" cx="${num(dot(DIAL, 0)[0])}" cy="${num(dot(DIAL, 0)[1])}" r="4"`)
    expect(dot(DIAL, 0)).toEqual([220, 44])
  })

  it('keeps the small rings on the icon ring', () => {
    expect(MINI.r).toBe(ICON.r)
    expect(MINI.box).toBe(ICON.box)
    expect(dot(MINI, 5)).toEqual(dot(ICON, 5))
  })

  it('formats numbers as brand_assets.num does', () => {
    expect([num(220), num(236.24), num(-0.04), num(1.25, 2), num(3.1)]).toEqual(['220', '236.2', '0', '1.25', '3.1'])
  })

  it('turns the shortest way to bring a phase to the top', () => {
    expect(turnToTop(0)).toBeCloseTo(0)
    expect(turnToTop(9)).toBeCloseTo(-170.526, 2)
    expect(nearestTurn(-170.5, turnToTop(10))).toBeCloseTo(-189.47, 1)
    expect(nearestTurn(-340, 0)).toBeCloseTo(-360)
    const [x, y] = at(DIAL, DIAL.r, 0.25)
    expect([Math.round(x), Math.round(y)]).toEqual([396, 220])
  })
})
