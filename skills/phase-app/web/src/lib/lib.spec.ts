import { describe, expect, it } from 'vitest'
import { describeCapture, dayPhrases, parseCapture } from './capture'
import { addDays, dateFormat, daysBetween, relativeDay, relativeFormat, shortDate, urgency, urgencyGlyph } from './dates'
import { visibleRange } from './VirtualList'

const today = '2026-11-27' // a Friday

describe('quick capture', () => {
  it('reads the example line', () => {
    expect(parseCapture('tomorrow 14:00 check ICA #eeg @jana', { today })).toEqual({
      title: 'check ICA', due: '2026-11-28', time: '14:00', tags: ['eeg'], owner: 'jana', level: null,
    })
  })

  it('reads language-neutral dates', () => {
    expect(parseCapture('send QC 2026-12-03', { today }).due).toBe('2026-12-03')
    expect(parseCapture('send QC +3d', { today }).due).toBe('2026-11-30')
    expect(parseCapture('send QC +2w', { today }).due).toBe('2026-12-11')
    expect(parseCapture('send QC 9:30', { today }).time).toBe('09:30')
  })

  it('reads relative phrases and weekdays from Intl', () => {
    expect(parseCapture('in 3 days write methods', { today }).due).toBe('2026-11-30')
    expect(parseCapture('monday write methods', { today })).toMatchObject({ due: '2026-11-30', title: 'write methods' })
    expect(parseCapture('Fri lab meeting', { today }).due).toBe('2026-12-04')
    expect(parseCapture('today check caps', { today }).due).toBe(today)
  })

  it('reads the date words of another language Intl knows', () => {
    const phrases = dayPhrases(['de'], today)
    expect(phrases.get('morgen')).toBe(1)
    expect(parseCapture('morgen ICA prüfen', { today, locales: ['de'] })).toMatchObject({ due: '2026-11-28', title: 'ICA prüfen' })
  })

  it('picks the board and expands an alias', () => {
    expect(parseCapture('^hive order caps', { today }).level).toBe('hive')
    expect(parseCapture('^hive:example-lab order caps', { today }).level).toBe('hive:example-lab')
    expect(parseCapture('ica sub-07', { today, aliases: { ica: 'Run ICA for' } }).title).toBe('Run ICA for sub-07')
  })

  it('keeps the first owner and every tag, and leaves the rest as the title', () => {
    const c = parseCapture('review #paper #stats @alex @jana draft', { today })
    expect(c).toMatchObject({ owner: 'alex', tags: ['paper', 'stats'], title: 'review @jana draft' })
  })

  it('describes the parse for the line under the field', () => {
    const c = parseCapture('tomorrow 14:00 check ICA #eeg @jana', { today })
    expect(describeCapture(c, today)).toEqual(['due tomorrow 14:00', '#eeg', '@jana'])
  })
})

describe('dates', () => {
  it('counts days and marks them by the legend', () => {
    expect(daysBetween(today, '2026-12-01')).toBe(4)
    expect(addDays(today, -30)).toBe('2026-10-28')
    expect(urgency('2026-11-26', today)).toBe('overdue')
    expect(urgency('2026-11-30', today)).toBe('soon')
    expect(urgency('2026-12-11', today)).toBe('near')
    expect(urgency('2026-12-12', today)).toBe('far')
    expect([urgencyGlyph('overdue'), urgencyGlyph('soon'), urgencyGlyph('near'), urgencyGlyph('far')]).toEqual(['warn', 'warn', 'soon', 'none'])
    expect(relativeDay('2026-11-28', today)).toBe('tomorrow')
  })
})

describe('virtual list', () => {
  it('renders only the rows in view plus a margin', () => {
    expect(visibleRange(0, 400, 40, 1000)).toEqual([0, 16])
    expect(visibleRange(4000, 400, 40, 1000)).toEqual([94, 116])
    expect(visibleRange(39_000, 1000, 40, 1000)).toEqual([969, 1000])
  })
})

describe('Intl formatters are built once', () => {
  it('returns the same formatter for the same locale and options, and still formats', () => {
    expect(dateFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' })).toBe(dateFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }))
    expect(dateFormat('en', { month: 'long' })).not.toBe(dateFormat('en', { month: 'short' }))
    expect(relativeFormat('en')).toBe(relativeFormat('en'))
    expect(shortDate('2026-11-27')).toMatch(/^(Nov 27|27 Nov)$/)
    expect(relativeDay('2026-11-28', '2026-11-27')).toBe('tomorrow')
  })
})
