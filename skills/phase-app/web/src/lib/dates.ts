// Dates as the terminal marks them (neuroflow-develop → Visual style): ⚠ overdue or due within three
// days, ▸ due within two weeks, · further away. Days are calendar days in the person's time zone.

import type { GlyphName } from '../design/Glyph'

export function todayIso(now: Date = new Date()): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}

/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  const utc = (iso: string) => {
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number) as [number, number, number]
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((utc(to) - utc(from)) / 86400000)
}

export type Urgency = 'overdue' | 'soon' | 'near' | 'far'

export function urgency(due: string, today: string = todayIso()): Urgency {
  const days = daysBetween(today, due)
  if (days < 0) return 'overdue'
  if (days <= 3) return 'soon'
  if (days <= 14) return 'near'
  return 'far'
}

export function urgencyGlyph(u: Urgency): GlyphName {
  return u === 'overdue' || u === 'soon' ? 'warn' : u === 'near' ? 'soon' : 'none'
}

/** "today", "tomorrow", "in 5 days", "3 days ago", or the date itself beyond two weeks. */
export function relativeDay(due: string, today: string = todayIso(), locale = 'en'): string {
  const days = daysBetween(today, due)
  if (Math.abs(days) <= 14) {
    return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day')
  }
  return shortDate(due, locale)
}

export function shortDate(iso: string, locale = 'en'): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number) as [number, number, number]
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)))
}

/** "09:40" for today, "yesterday 15:10", or "24 Nov" for an ISO timestamp. */
export function when(isoTime: string, now: Date = new Date(), locale = 'en'): string {
  const t = new Date(isoTime)
  if (Number.isNaN(t.getTime())) return isoTime
  const days = daysBetween(todayIso(t), todayIso(now))
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
  if (days === 0) return hm
  if (days === 1) return `${new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day')} ${hm}`
  return shortDate(todayIso(t), locale)
}
