// The ring components render the legend and answer the keyboard.

import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GLYPH_CHAR, Glyph } from './Glyph'
import { PhaseRing } from './PhaseRing'
import { PHASE_IDS, type PhaseState } from './phases'
import { AgendaRing, MiniRing, PeopleRing, SPIKE, Spiking, SyncRing, agendaArcs, overallSync } from './rings'

let host: HTMLDivElement
const mount = (node: preact.VNode) => {
  host = document.createElement('div')
  document.body.appendChild(host)
  act(() => render(node, host))
  return host
}
afterEach(() => {
  render(null, host)
  host.remove()
})

const phases = PHASE_IDS.map((id, i) => ({ id, state: (i < 8 ? 'visited' : i === 8 ? 'current' : i === 9 ? 'next' : 'not-started') as PhaseState }))

describe('PhaseRing', () => {
  it('draws nineteen dots in their states and turns the current one to the top', () => {
    const el = mount(<PhaseRing phases={phases} selected="data-preprocess" onSelect={() => {}} />)
    const dots = el.querySelectorAll('[data-phase]')
    expect(dots).toHaveLength(19)
    expect(el.querySelector('[data-phase="data-preprocess"]')?.getAttribute('data-state')).toBe('current')
    expect(el.querySelector('[data-phase="data-analyze"] .ap-ring__arrow')).not.toBeNull()
    expect(el.querySelector('.ap-ring__turn')?.getAttribute('data-turn')).toBe('-151.579')
    expect(el.querySelector('.ap-ring__name')?.textContent).toBe('data-preprocess')
    expect(el.querySelector('[aria-checked="true"]')?.getAttribute('tabindex')).toBe('0')
  })

  it('moves round the ring with the arrows and with h and l', () => {
    const onSelect = vi.fn()
    const el = mount(<PhaseRing phases={phases} selected="data-preprocess" onSelect={onSelect} />)
    const current = el.querySelector('[data-phase="data-preprocess"]')!
    act(() => { current.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    act(() => { current.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true })) })
    const first = el.querySelector('[data-phase="ideation"]')!
    act(() => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(onSelect.mock.calls.map(c => c[0])).toEqual(['data-analyze', 'data', 'notes'])
  })
})

describe('derived rings', () => {
  it('draws the mini ring with the current phase on top', () => {
    const el = mount(<MiniRing phase="paper" visited={['ideation']} />)
    expect(el.querySelectorAll('circle')).toHaveLength(19)
    expect(el.querySelectorAll('.is-current')).toHaveLength(1)
    expect(el.querySelector('svg')?.getAttribute('aria-label')).toBe('phase paper, 14 of 19')
  })

  it('draws one dot per repository and breathes while one syncs', () => {
    const repos = [
      { key: 'a', state: 'synced' as const, ahead: 0, behind: 0, last: null },
      { key: 'b', state: 'syncing' as const, ahead: 0, behind: 0, last: null },
    ]
    const el = mount(<SyncRing repos={repos} />)
    expect(el.querySelectorAll('.ap-sync__dot')).toHaveLength(2)
    expect(el.querySelector('svg')?.classList.contains('is-busy')).toBe(true)
    expect(overallSync([...repos, { key: 'c', state: 'needs-you', ahead: 0, behind: 0, last: null }])).toBe('needs-you')
  })

  it('spikes through the terminal frames, with a still frame for reduced motion', () => {
    expect(SPIKE.join(' ')).toBe('◌ ○ ◎ ◉ ● ◉ ◎ ○')
    const el = mount(<Spiking />)
    expect(el.querySelectorAll('.ap-spike__frame')).toHaveLength(8)
    expect(el.querySelector('.ap-spike__still')).not.toBeNull()
    expect(el.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('Loading')
  })

  it('shares the agenda ring by minutes and draws the people ring', () => {
    const arcs = agendaArcs([{ title: 'a', minutes: 10, state: 'done' }, { title: 'b', minutes: 30, state: 'now' }], 0)
    expect(arcs).toEqual([{ from: 0, to: 0.25 }, { from: 0.25, to: 1 }])
    const el = mount(<div><AgendaRing items={[{ title: 'a', minutes: 10, state: 'done' }]} /><PeopleRing people={[{ handle: 'jana', present: true }, { handle: 'alex', present: false }]} /></div>)
    expect(el.querySelectorAll('.ap-people__dot.is-here')).toHaveLength(1)
    expect(el.querySelectorAll('.ap-agenda__arc')).toHaveLength(1)
  })
})

describe('glyphs', () => {
  it('has one SVG per legend mark, each carrying its terminal character', () => {
    for (const [name, ch] of Object.entries(GLYPH_CHAR)) {
      const el = mount(<Glyph name={name as keyof typeof GLYPH_CHAR} />)
      expect(el.querySelector('svg')?.getAttribute('data-glyph')).toBe(ch)
      expect(el.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
      render(null, host)
      host.remove()
    }
    mount(<span />)
  })
})
