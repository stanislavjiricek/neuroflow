import { describe, expect, it } from 'vitest'
import type { Run } from '../../api/lab'
import { applyEntry, bookingsOn, clock, dayLabel, sections, tabOf, timeRange, timerOf, weekDays, weekStart } from './lab-model'

const run: Run = {
  id: '20261127-sub-04-eeg', code: 'sub-04', template: 'eeg', title: 'EEG', by: 'jana', started: '2026-11-27T09:00:00Z', ended: null,
  steps: [
    { id: 's1', text: 'Consent', section: 'Before', minutes: null },
    { id: 's2', text: 'Impedances', section: 'Before', minutes: 10 },
    { id: 's3', text: 'Rest', section: 'During', minutes: 5 },
  ],
  checked: {}, timers: {}, notes: [], deviations: [], done: 0, total: 3,
}

describe('lab model', () => {
  it('finds the Monday and the seven days of a week', () => {
    expect(weekStart('2026-11-27')).toBe('2026-11-23')
    expect(weekStart('2026-11-23')).toBe('2026-11-23')
    expect(weekStart('2026-11-29')).toBe('2026-11-23')
    expect(weekDays('2026-11-23')).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'])
    expect(dayLabel('2026-11-27', 4)).toBe('Fri 27.11.')
  })

  it('puts a booking on every day it touches', () => {
    const b = { id: 'b-1', resource: 'eeg', start: '2026-11-27T22:00', end: '2026-11-28T02:00', by: 'jana', kind: 'booking' as const, conflict: false, mine: true }
    expect(bookingsOn([b], 'eeg', '2026-11-27')).toHaveLength(1)
    expect(bookingsOn([b], 'eeg', '2026-11-28')).toHaveLength(1)
    expect(bookingsOn([b], 'eeg', '2026-11-29')).toHaveLength(0)
    expect(bookingsOn([b], 'amp', '2026-11-27')).toHaveLength(0)
    expect(timeRange(b)).toBe('11-27 22:00–11-28 02:00')
    expect(timeRange({ start: '2026-11-27T09:00', end: '2026-11-27T11:30' })).toBe('09:00–11:30')
  })

  it('groups steps by section and reads tabs', () => {
    expect(sections(run.steps).map(s => [s.section, s.steps.length])).toEqual([['Before', 2], ['During', 1]])
    expect(tabOf('roster')).toBe('roster')
    expect(tabOf('run')).toBe('run')
    expect(tabOf('../etc')).toBe('overview')
    expect(tabOf(null)).toBe('overview')
  })

  it('counts a timer down and into overtime', () => {
    const start = Date.parse('2026-11-27T09:00:00Z')
    const s2 = run.steps[1]!
    expect(timerOf(run, s2, start)).toEqual({ state: 'idle', left: 600_000 })
    const running = applyEntry(run, { kind: 'timer', step: 's2', action: 'start' }, '2026-11-27T09:00:00Z')
    expect(timerOf(running, s2, start + 61_000)).toEqual({ state: 'running', left: 539_000 })
    expect(timerOf(running, s2, start + 660_000).state).toBe('over')
    expect(clock(539_000)).toBe('8:59')
    expect(clock(-60_000)).toBe('−1:00')
    expect(clock(3_725_000)).toBe('1:02:05')
    const stopped = applyEntry(running, { kind: 'timer', step: 's2', action: 'stop' }, '2026-11-27T09:04:00Z')
    expect(timerOf(stopped, s2, start + 999_999)).toEqual({ state: 'stopped', left: 360_000 })
  })

  it('applies a log entry before the server answers', () => {
    const checked = applyEntry(run, { kind: 'check', step: 's1' }, '2026-11-27T09:01:00Z')
    expect(checked.done).toBe(1)
    expect(run.done).toBe(0)
    expect(applyEntry(checked, { kind: 'uncheck', step: 's1' }, 'x').done).toBe(0)
    const dev = applyEntry(checked, { kind: 'deviation', step: 's2', text: 'Cz high' }, '2026-11-27T09:05:00Z')
    expect(dev.deviations).toEqual([{ at: '2026-11-27T09:05:00Z', text: 'Cz high', step: 's2' }])
    expect(applyEntry(dev, { kind: 'end', outcome: 'completed' }, 'z').ended).toEqual({ at: 'z', outcome: 'completed' })
  })
})
