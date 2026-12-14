import { describe, expect, it } from 'vitest'
import { byPerson, firstOutcome, roundsOf } from './Meeting'
import type { Round, Stop } from './types'

const round = (id: string, line: number, heading: string, kind: Round['kind'], minutes: number | null = null): Round =>
  ({ id, line, heading, kind, minutes, blocks: [{ type: 'bullet', text: `${heading} line`, line: line + 1 } as Round['blocks'][number]], people: [] })
const stop = (id: string, kind: Stop['kind'], line: number, text = id): Stop => ({ id, kind, line, text, owner: null, private: false })

describe('the agenda by rounds (#297)', () => {
  it('puts each item under its round, a tension of tensions.md under the first Tensions round, actions last', () => {
    const rounds = [round('r10', 10, 'Check-in', 'round', 5), round('r14', 14, 'Updates', 'update', 10), round('r20', 20, 'Tensions', 'tension')]
    const stops = [stop('u15', 'update', 15), stop('t21', 'tension', 21), stop('t-0123abcd', 'tension', 0), stop('a40', 'action', 40)]
    const out = roundsOf(rounds, stops)
    expect(out.map(r => r.title)).toEqual(['1. Check-in', '2. Updates', '3. Tensions', 'Action items'])
    expect(out[0]!.stops).toEqual([])
    expect(out[0]!.blocks.map(b => b.text)).toEqual(['Check-in line'])
    expect(out[1]!.stops.map(s => s.id)).toEqual(['u15'])
    expect(out[2]!.stops.map(s => s.id)).toEqual(['t21', 't-0123abcd'])
    expect(out[3]!.stops.map(s => s.id)).toEqual(['a40'])
    expect(out[0]!.minutes).toBe(5)
  })

  it('without rounds: Updates, Tensions, Action items', () => {
    const out = roundsOf([], [stop('u3', 'update', 3), stop('t5', 'tension', 5), stop('a9', 'action', 9)])
    expect(out.map(r => r.title)).toEqual(['Updates', 'Tensions', 'Action items'])
  })
})

describe('the close confirms what was settled live (#297)', () => {
  const settled = (outcome: 'decision' | 'tasks' | 'info' | 'open', text?: string) => ({ id: 'ana:3', by: 'ana', at: '', outcome, ...(text ? { text } : {}) })
  it('takes the settled outcome first', () => {
    expect(firstOutcome({ tasks: [], decisions: ['said live'], settled: settled('info') })).toEqual({ kind: 'info', text: '' })
    expect(firstOutcome({ tasks: [], decisions: [], settled: settled('decision', 'Average reference') })).toEqual({ kind: 'decision', text: 'Average reference' })
    expect(firstOutcome({ tasks: ['hive:x'], decisions: [], settled: settled('tasks') })).toEqual({ kind: 'tasks', text: '' })
  })
  it('falls back when nothing was settled, or tasks were settled but none exist', () => {
    expect(firstOutcome({ tasks: [], decisions: ['We buy in bulk'], settled: null })).toEqual({ kind: 'decision', text: 'We buy in bulk' })
    expect(firstOutcome({ tasks: [], decisions: [], settled: settled('tasks') })).toEqual({ kind: '', text: '' })
  })
})

describe('updates and tensions by person (#311)', () => {
  const block = (line: number) => ({ type: 'bullet', text: `line ${line}`, line } as Round['blocks'][number])
  it('groups updates under the person block they sit in, named from the roster', () => {
    const people: Round['people'] = [{ handle: 'ana', name: 'Ana', blocks: [block(12), block(13)] }, { handle: 'ben', name: 'Ben', blocks: [block(16)] }]
    const stops = [stop('u12', 'update', 12), stop('u16', 'update', 16), stop('u13', 'update', 13), stop('u20', 'update', 20)]
    const out = byPerson(stops, people, new Map([['ana', 'Ana Example']]))
    expect(out.map(g => [g.key, g.name, g.stops.map(s => s.id)])).toEqual([
      ['ana', 'Ana Example', ['u12', 'u13']], ['ben', 'Ben', ['u16']], ['', 'Nobody named', ['u20']],
    ])
  })

  it('groups tensions by who raised them, an agenda line by its owner', () => {
    const t1 = { ...stop('t-0123abcd', 'tension', 0), by: 'vlasta', entry: true }
    const t2 = { ...stop('t21', 'tension', 21), owner: 'ana' }
    const t3 = { ...stop('t-89abcdef', 'tension', 0), by: 'Vlasta', entry: true }
    const out = byPerson([t1, t2, t3])
    expect(out.map(g => [g.key, g.stops.map(s => s.id)])).toEqual([['vlasta', ['t-0123abcd', 't-89abcdef']], ['ana', ['t21']]])
  })
})
