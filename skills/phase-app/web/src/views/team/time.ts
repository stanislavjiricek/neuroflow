// lib/dates.ts's words for times and days, with the Intl formatters made once: the Team views show dozens of
// dates at a time, and building a formatter per date would cost the view change its 100 ms budget.

import { daysBetween, todayIso } from '../../lib/dates'

let relative: Intl.RelativeTimeFormat | null = null
let day: Intl.DateTimeFormat | null = null

function rtf(): Intl.RelativeTimeFormat {
  return (relative ??= new Intl.RelativeTimeFormat('en', { numeric: 'auto' }))
}

function dtf(): Intl.DateTimeFormat {
  return (day ??= new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }))
}

export function shortDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number) as [number, number, number]
  return dtf().format(new Date(Date.UTC(y, m - 1, d)))
}

/** "today", "tomorrow", "in 5 days", "3 days ago", or the date beyond two weeks. */
export function relativeDay(due: string, today: string = todayIso()): string {
  const days = daysBetween(today, due)
  return Math.abs(days) <= 14 ? rtf().format(days, 'day') : shortDate(due)
}

/** "09:40" for today, "yesterday 15:10", or "24 Nov" for a timestamp. */
export function when(isoTime: string, now: Date = new Date()): string {
  const t = new Date(isoTime)
  if (Number.isNaN(t.getTime())) return isoTime
  const days = daysBetween(todayIso(t), todayIso(now))
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  if (days === 0) return hm
  if (days === 1) return `${rtf().format(-1, 'day')} ${hm}`
  return shortDate(todayIso(t))
}
