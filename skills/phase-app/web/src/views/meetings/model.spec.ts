import { describe, expect, it } from 'vitest'
import {
  agendaItems, byLevel, countdownText, curtained, followedStop, meetingsOn, monthGrid, normalizeAction, parseAction, parseShorthand,
  rowKey, scheduleText, secondsUntil, shiftMonth, startOf, step, titleCountdown, withPrefix,
} from './model'

const at = (s: string) => new Date(s)

describe('time', () => {
  it('reads a meeting date as local wall time', () => {
    expect(startOf('2026-11-27T10:08')?.getHours()).toBe(10)
    expect(startOf('2026-11-27')?.getDate()).toBe(27)
    expect(startOf('soon')).toBeNull()
    expect(secondsUntil('2026-11-27T10:08', at('2026-11-27T10:00:00'))).toBe(480)
  })

  it('says how far away a meeting is', () => {
    expect(countdownText(480)).toBe('in 8 min')
    expect(countdownText(20)).toBe('in 1 min')
    expect(countdownText(-30)).toBe('now')
    expect(countdownText(3900)).toBe('in 1 h 5 min')
    expect(countdownText(7200)).toBe('in 2 h')
    expect(countdownText(3 * 86400)).toBe('in 3 days')
    expect(countdownText(-720)).toBe('12 min ago')
  })
})

describe('the tab title', () => {
  const rows = [
    { title: 'Lab meeting', start: '2026-11-27T10:08', minutes: 45, closed: null },
    { title: 'Journal club', start: '2026-11-27T10:30', minutes: 60, closed: null },
    { title: 'Kick-off', start: '2026-11-27T10:02', minutes: 60, closed: '2026-11-27' },
  ]

  it('counts down the soonest meeting within ten minutes, never a closed one', () => {
    expect(titleCountdown(rows, at('2026-11-27T10:00:00'))).toBe('8 min · Lab meeting · ')
    expect(titleCountdown(rows, at('2026-11-27T09:40:00'))).toBeNull()
    expect(titleCountdown(rows, at('2026-11-27T10:20:00'))).toBe('10 min · Journal club · ')
    expect(titleCountdown(rows.slice(0, 1), at('2026-11-27T10:20:00'))).toBe('now · Lab meeting · ')
    expect(titleCountdown(rows.slice(0, 1), at('2026-11-27T11:00:00'))).toBeNull()
    expect(titleCountdown([{ ...rows[0]!, cancelled: true }], at('2026-11-27T10:00:00'))).toBeNull()
  })

  it('replaces its own prefix and leaves the rest of the title', () => {
    expect(withPrefix('Board · neuroflow', '8 min · Lab · ', null)).toBe('8 min · Lab · Board · neuroflow')
    expect(withPrefix('8 min · Lab · Board · neuroflow', '7 min · Lab · ', '8 min · Lab · ')).toBe('7 min · Lab · Board · neuroflow')
    expect(withPrefix('7 min · Lab · Board · neuroflow', null, '7 min · Lab · ')).toBe('Board · neuroflow')
    expect(withPrefix('Inbox · neuroflow', '7 min · Lab · ', '8 min · Lab · ')).toBe('7 min · Lab · Inbox · neuroflow')
  })
})

describe('the live shorthands', () => {
  it('reads a:, d:, t:, next and plain notes', () => {
    expect(parseShorthand('a: Book the room → @alex')).toEqual({ kind: 'action', text: 'Book the room → @alex' })
    expect(parseShorthand('D: average reference')).toEqual({ kind: 'decision', text: 'average reference' })
    expect(parseShorthand('t:who owns it?')).toEqual({ kind: 'tension', text: 'who owns it?' })
    expect(parseShorthand('next')).toEqual({ kind: 'next' })
    expect(parseShorthand('back')).toEqual({ kind: 'back' })
    expect(parseShorthand('the drift is gone')).toEqual({ kind: 'note', text: 'the drift is gone' })
    expect(parseShorthand('a:   ')).toBeNull()
    expect(parseShorthand('  ')).toBeNull()
  })

  it('reads an action item as meeting_close.py does', () => {
    expect(parseAction('Book the EEG room → @alex due:2026-12-04 [hive]')).toEqual({ title: 'Book the EEG room', owner: 'alex', due: '2026-12-04', level: 'hive', column: null })
    expect(parseAction('Write it -> @jana [flowie/ready]')).toEqual({ title: 'Write it', owner: 'jana', due: null, level: 'flowie', column: 'ready' })
    expect(parseAction('Plain item [active]')).toEqual({ title: 'Plain item', owner: null, due: null, level: null, column: 'active' })
  })

  it('gives a trailing @owner its arrow, so the action is a task at once (#285)', () => {
    expect(normalizeAction('Check the coffee supply @vlasta')).toBe('Check the coffee supply → @vlasta')
    expect(normalizeAction('Check it @vlasta due:2026-12-05')).toBe('Check it → @vlasta due:2026-12-05')
    expect(normalizeAction('Check it due:2026-12-05 @vlasta')).toBe('Check it due:2026-12-05 → @vlasta')
    expect(normalizeAction('Check it @vlasta [hive]')).toBe('Check it → @vlasta [hive]')
    expect(normalizeAction('Check it → @vlasta')).toBe('Check it → @vlasta')
    expect(normalizeAction('Check it -> @vlasta')).toBe('Check it -> @vlasta')
    expect(normalizeAction('Ask @vlasta about the caps')).toBe('Ask @vlasta about the caps')
    expect(normalizeAction('Write to a@example.org')).toBe('Write to a@example.org')
    expect(normalizeAction('@vlasta')).toBe('@vlasta')
    expect(parseAction(normalizeAction('Order caps @alex due:2026-12-04')).owner).toBe('alex')
  })
})

describe('the agenda', () => {
  const stops = [
    { id: 'u1', kind: 'update' as const, text: 'one' },
    { id: 'u2', kind: 'update' as const, text: 'two' },
    { id: 't3', kind: 'tension' as const, text: 'three' },
    { id: 'a4', kind: 'action' as const, text: 'four' },
  ]

  it('gives updates two minutes and shares the rest, marking done, now and next', () => {
    const items = agendaItems(stops, 44, 't3')
    expect(items.map(i => i.minutes)).toEqual([2, 2, 20, 20])
    expect(items.map(i => i.state)).toEqual(['done', 'done', 'now', 'next'])
    expect(agendaItems([], 30, null)).toEqual([])
    expect(agendaItems(stops, 30, null).every(i => i.state === 'next')).toBe(true)
  })

  it('steps through the stops and stops at both ends', () => {
    expect(step(stops, null, 1)).toBe('u1')
    expect(step(stops, null, -1)).toBe('a4')
    expect(step(stops, 'u2', 1)).toBe('t3')
    expect(step(stops, 'a4', 1)).toBe('a4')
    expect(step(stops, 'u1', -1)).toBe('u1')
    expect(step([], 'u1', 1)).toBeNull()
  })

  it('follows the presenter only when the person opted in', () => {
    const live = { presenter: 'alex', position: { item: 't3', at: '' }, me: 'jana' }
    expect(followedStop(live, true, 'u1', stops)).toEqual({ stop: 't3', following: true })
    expect(followedStop(live, false, 'u1', stops)).toEqual({ stop: 'u1', following: false })
    expect(followedStop({ ...live, me: 'alex' }, true, 'u1', stops)).toEqual({ stop: 'u1', following: false })
    expect(followedStop({ ...live, position: { item: 'u9', at: '' } }, true, 'u1', stops)).toEqual({ stop: 'u1', following: false })
  })

  it('the curtain leaves out everything private', () => {
    expect(curtained([{ private: true }, { private: false }, {}], true)).toEqual([{ private: false }, {}])
    expect(curtained([{ private: true }], false)).toHaveLength(1)
  })
})

describe('the calendar', () => {
  it('lays out six weeks from the Monday before the first', () => {
    const grid = monthGrid(2026, 10)
    expect(grid).toHaveLength(6)
    expect(grid[0]![0]).toBe('2026-10-26')
    expect(grid[0]![6]).toBe('2026-11-01')
    expect(grid[5]![6]).toBe('2026-12-06')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
  })

  it('finds the meetings of a day and of a level', () => {
    const rows = [{ start: '2026-11-27T15:00', level: 'project' }, { start: '2026-11-27T10:08', level: 'hive:x' }, { start: null, level: 'flowie' }]
    expect(meetingsOn(rows, '2026-11-27').map(r => r.level)).toEqual(['hive:x', 'project'])
    expect(byLevel(rows, 'all')).toHaveLength(3)
    expect(byLevel(rows, 'flowie')).toHaveLength(1)
  })
})

describe('recurring series', () => {
  it('names a schedule in words', () => {
    expect(scheduleText({ interval: 1, weekday: 'mon', time: '10:00' })).toBe('every Monday at 10:00')
    expect(scheduleText({ interval: 2, weekday: 'thu', time: '15:00', until: '2027-01-14' })).toBe('every 2 weeks on Thursday at 15:00 until 2027-01-14')
  })

  it('keys a date without a file apart from every file', () => {
    expect(rowKey({ level: 'hive:x', file: null, series: 'weekly', occurrence: '2026-11-30' })).toBe('hive:x|weekly@2026-11-30')
    expect(rowKey({ level: 'hive:x', file: '2026-11-30-weekly.md', series: 'weekly', occurrence: '2026-11-30' })).toBe('hive:x|2026-11-30-weekly.md')
  })
})
