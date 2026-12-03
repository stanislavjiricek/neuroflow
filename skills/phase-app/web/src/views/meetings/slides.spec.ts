import { describe, expect, it } from 'vitest'
import { slideForItem } from './Projector'
import { chunk, roundPlace, roundRing, slidesOf } from './slides'
import type { Block, Round, Stop } from './types'

const bullet = (line: number, text: string, extra: Partial<Block> = {}): Block => ({ type: 'bullet', text, line, private: false, depth: 0, ...extra })

const ROUNDS: Round[] = [
  { id: 'r10', line: 10, heading: 'Check-in', kind: 'round', minutes: 5, blocks: [{ type: 'text', text: 'How everyone arrives', line: 12, private: false }], people: [] },
  {
    id: 'r14', line: 14, heading: 'Checklist', kind: 'round', minutes: null, people: [],
    blocks: [{ type: 'table', text: '', line: 16, private: false, rows: [['item', 'done'], ['Backups', 'no']] }],
  },
  {
    id: 'r20', line: 20, heading: 'Updates', kind: 'update', minutes: 10, blocks: [],
    people: [
      { handle: 'alice', name: 'Alice Example', blocks: [bullet(23, 'Pilot data collected (12 subjects)'), bullet(24, 'Preprocessing pipeline merged')] },
      { handle: 'bob', name: 'Bob Example', blocks: [bullet(27, 'Grant draft sent to PI'), bullet(28, 'my own note', { private: true })] },
    ],
  },
  { id: 'r30', line: 30, heading: 'Tensions', kind: 'tension', minutes: null, blocks: [], people: [] },
  {
    id: 'r32', line: 32, heading: 'Process tensions', kind: 'tension', minutes: null, people: [],
    blocks: [bullet(33, 'Who reviews the pipeline? — @bob', { owner: 'bob' }), bullet(34, 'two reviewers?', { depth: 1 }), bullet(35, 'Room for the pilot')],
  },
]
const ITEMS: Stop[] = [{ id: 'a50', kind: 'action', line: 50, text: 'Book the room', title: 'Book the room', owner: 'bob', due: '2026-12-05', private: false, done: false }]

describe('the projector as one presentation of the whole agenda', () => {
  it('walks every round in order: a person per update slide with their name, a slide per tension, then the actions', () => {
    const slides = slidesOf({ rounds: ROUNDS, stops: [], items: ITEMS }, true)
    expect(slides.map(s => s.title)).toEqual([
      'Check-in', 'Checklist', 'Updates', 'Updates — Alice Example', 'Updates — Bob Example',
      'Tensions', 'Process tensions', 'Who reviews the pipeline? — @bob', 'Room for the pilot', 'Action items',
    ])
    expect(slides.find(s => s.id === 'r14')!.blocks[0]!.type).toBe('table')
    expect(slides.find(s => s.title === 'Who reviews the pipeline? — @bob')!.blocks.map(b => b.text)).toEqual(['two reviewers?'])
    expect(slides.find(s => s.id === 'r30')!.blocks).toEqual([])
  })

  it('hides the person\'s own lines behind the curtain, and shows them when it is open', () => {
    const closed = slidesOf({ rounds: ROUNDS, stops: [], items: [] }, true)
    expect(closed.find(s => s.title.endsWith('Bob Example'))!.blocks.map(b => b.text)).toEqual(['Grant draft sent to PI'])
    const open = slidesOf({ rounds: ROUNDS, stops: [], items: [] }, false)
    expect(open.find(s => s.title.endsWith('Bob Example'))!.blocks).toHaveLength(2)
  })

  it('continues what does not fit on the next slide', () => {
    const many = Array.from({ length: 20 }, (_, i) => bullet(100 + i, `item ${i}`))
    expect(chunk(many, 9).map(p => p.length)).toEqual([9, 9, 2])
    expect(chunk([], 9)).toEqual([[]])
    const slides = slidesOf({ rounds: [{ id: 'r90', line: 90, heading: 'Metrics', kind: 'round', minutes: null, blocks: many, people: [] }], stops: [], items: [] }, true)
    expect(slides.map(s => [s.id, s.part, s.parts])).toEqual([['r90', 1, 3], ['r90-2', 2, 3], ['r90-3', 3, 3]])
  })

  it('gives the ring one arc per round: the stated minutes, the rest shared', () => {
    const slides = slidesOf({ rounds: ROUNDS, stops: [], items: [] }, true)
    const ring = roundRing(slides, ROUNDS, 60, 'r20-bob')
    expect(ring.map(r => [r.title, r.minutes, r.state])).toEqual([
      ['Check-in', 5, 'done'], ['Checklist', 15, 'done'], ['Updates', 10, 'now'], ['Tensions', 15, 'next'], ['Process tensions', 15, 'next'],
    ])
    expect(roundPlace(slides, slides.find(s => s.id === 'r20-bob')!)).toEqual({ at: 3, of: 5 })
  })

  it('falls back to the stops when the server sends no rounds', () => {
    const stops: Stop[] = [{ id: 'u12', kind: 'update', line: 12, text: 'Re-run ICA — @ana', owner: 'ana', private: false }]
    expect(slidesOf({ stops, items: [] }, true).map(s => s.id)).toEqual(['u12'])
  })

  it('maps a stop a presenter shares from the meeting page to the slide holding its line', () => {
    const slides = slidesOf({ rounds: ROUNDS, stops: [], items: [] }, true)
    expect(slideForItem(slides, 'u24')).toBe('r20-alice')
    expect(slideForItem(slides, 't33')).toBe('r32-t33')
    expect(slideForItem(slides, 'r10')).toBe('r10')
  })

  it('gives each tension of tensions.md its own slide, keyed by its id (#286)', () => {
    const entry = (key: string, text: string, by: string): Block => ({ type: 'bullet', text, line: 0, private: false, depth: 0, key, tension: key, by, owner: null })
    const rounds: Round[] = [{ id: 'r0', line: 0, heading: 'Tensions', kind: 'tension', minutes: null, people: [],
      blocks: [entry('t-0000000a', 'Which reference?', 'ana'), entry('t-0000000b', 'Who books the room?', 'ben')] }]
    const slides = slidesOf({ rounds, stops: [], items: [] }, true)
    expect(slides.map(s => [s.id, s.title, s.owner ?? null])).toEqual([
      ['r0', 'Tensions', null], ['r0-t-0000000a', 'Which reference?', 'ana'], ['r0-t-0000000b', 'Who books the room?', 'ben'],
    ])
    expect(new Set(slides.map(s => s.id)).size).toBe(slides.length)
    for (const s of slides) expect(s.id).toMatch(/^(?:r\d{1,5}(?:-[a-z0-9][a-z0-9-]{0,60})?|actions(?:-\d{1,3})?)$/)
    expect(slideForItem(slides, 't-0000000b')).toBe('r0-t-0000000b')
    expect(roundRing(slides, rounds, 30, 'r0-t-0000000a').map(i => [i.title, i.state])).toEqual([['Tensions', 'now']])
  })
})
