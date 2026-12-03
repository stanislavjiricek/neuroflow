// The meetings area's pure logic, tested on its own: countdowns (in the list and the tab title), the
// live shorthands of /meeting --live (a:, d:, t:, next), the agenda ring's arcs, the month grid and
// follow-me.

import type { GlyphName } from '../../design/Glyph'
import { dateFormat } from '../../lib/dates'
import type { AgendaItem } from '../../design/rings'
import type { LiveState, MeetingRow, MeetingState, Schedule, Stop, Weekday } from './types'

// ── time ──────────────────────────────────────────────────────────────────────────────────────
/** A meeting's start as local wall time (meeting dates carry no zone). */
export function startOf(start: string | null | undefined): Date | null {
  if (!start) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(start)
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0))
}

export function secondsUntil(start: string | null | undefined, now: Date = new Date()): number | null {
  const at = startOf(start)
  return at ? Math.round((at.getTime() - now.getTime()) / 1000) : null
}

/** "in 8 min", "in 2 h 5 min", "in 3 days", "now", "12 min ago". */
export function countdownText(seconds: number): string {
  if (seconds <= 0 && seconds > -60) return 'now'
  const future = seconds > 0
  const s = Math.abs(seconds)
  let span: string
  if (s < 3600) span = `${Math.max(1, Math.ceil(s / 60))} min`
  else if (s < 86400) {
    const h = Math.floor(s / 3600)
    const min = Math.round((s % 3600) / 60)
    span = min ? `${h} h ${min} min` : `${h} h`
  } else {
    const d = Math.round(s / 86400)
    span = `${d} ${d === 1 ? 'day' : 'days'}`
  }
  return future ? `in ${span}` : `${span} ago`
}

/** "Fri 27 Nov, 10:08" */
export function whenText(start: string | null, locale = 'en-GB'): string {
  const at = startOf(start)
  if (!at) return 'no date'
  const day = dateFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(at)
  if (!/T\d{2}:\d{2}/.test(start ?? '')) return day
  return `${day}, ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

export const TITLE_WINDOW = 600

/**
 * The tab title's prefix while a meeting starts within ten minutes (or runs): "8 min · Lab meeting · ".
 * null otherwise. A closed meeting never counts.
 */
export function titleCountdown(rows: (Pick<MeetingRow, 'title' | 'start' | 'minutes' | 'closed'> & { cancelled?: boolean })[], now: Date = new Date()): string | null {
  let best: { s: number; title: string; running: boolean } | null = null
  for (const row of rows) {
    if (row.closed || row.cancelled) continue
    const s = secondsUntil(row.start, now)
    if (s === null) continue
    const running = s <= 0 && -s < row.minutes * 60
    if (!running && (s <= 0 || s > TITLE_WINDOW)) continue
    if (!best || s > 0 && (best.running || s < best.s)) best = { s, title: row.title, running }
  }
  if (!best) return null
  if (best.running) return `now · ${best.title} · `
  const min = Math.max(1, Math.ceil(best.s / 60))
  return `${min} min · ${best.title} · `
}

/** The base title with any earlier countdown prefix taken off. */
export function withPrefix(title: string, prefix: string | null, previous: string | null): string {
  const base = previous && title.startsWith(previous) ? title.slice(previous.length) : title
  return prefix ? prefix + base : base
}

// ── states ────────────────────────────────────────────────────────────────────────────────────
export const STATE_WORD: Record<MeetingState, string> = {
  now: 'now', next: 'next', upcoming: 'upcoming', 'not-closed': 'not closed', closed: 'closed', undated: 'no date',
  cancelled: 'cancelled', past: 'past',
}

export const STATE_GLYPH: Record<MeetingState, GlyphName> = {
  now: 'current', next: 'next', upcoming: 'not-started', 'not-closed': 'warn', closed: 'visited', undated: 'none',
  cancelled: 'none', past: 'none',
}

// ── recurring series ──────────────────────────────────────────────────────────────────────────
/** One row's key in a list: its file, or a series' date that has none yet. */
export function rowKey(row: Pick<MeetingRow, 'level' | 'file' | 'series' | 'occurrence'>): string {
  return `${row.level}|${row.file ?? `${row.series ?? ''}@${row.occurrence ?? ''}`}`
}

export const WEEKDAYS: { key: Weekday; name: string }[] = [
  { key: 'mon', name: 'Monday' }, { key: 'tue', name: 'Tuesday' }, { key: 'wed', name: 'Wednesday' },
  { key: 'thu', name: 'Thursday' }, { key: 'fri', name: 'Friday' }, { key: 'sat', name: 'Saturday' }, { key: 'sun', name: 'Sunday' },
]

/** "every Monday at 10:00", "every 2 weeks on Monday at 10:00", "… until 2027-06-29". */
export function scheduleText(s: Pick<Schedule, 'interval' | 'weekday' | 'time' | 'until'>): string {
  const day = WEEKDAYS.find(w => w.key === s.weekday)?.name ?? s.weekday
  const every = s.interval > 1 ? `every ${s.interval} weeks on ${day}` : `every ${day}`
  return `${every} at ${s.time}${s.until ? ` until ${s.until}` : ''}`
}

// ── the live shorthands ───────────────────────────────────────────────────────────────────────
export type Shorthand =
  | { kind: 'note' | 'action' | 'decision' | 'tension'; text: string }
  | { kind: 'next' | 'back' }
  | null

/** One line of live capture: `a:` an action item, `d:` a decision, `t:` a tension, `next`, anything else a note. */
export function parseShorthand(line: string): Shorthand {
  const text = line.trim()
  if (!text) return null
  if (/^(next|n)$/i.test(text)) return { kind: 'next' }
  if (/^(back|prev|previous)$/i.test(text)) return { kind: 'back' }
  const m = /^([adt]):\s*(.*)$/i.exec(text)
  if (m) {
    const body = m[2]!.trim()
    if (!body) return null
    const kind = ({ a: 'action', d: 'decision', t: 'tension' } as const)[m[1]!.toLowerCase() as 'a' | 'd' | 't']
    return { kind, text: body }
  }
  return { kind: 'note', text }
}

export interface ParsedAction {
  title: string
  owner: string | null
  due: string | null
  level: string | null
  column: string | null
}

/** An action item's parts as meeting_close.py reads them: `title → @owner due:YYYY-MM-DD [level/column]`. */
export function parseAction(text: string): ParsedAction {
  let rest = text.trim()
  let level: string | null = null
  let column: string | null = null
  const annot = /\[\s*([A-Za-z][\w-]*)\s*(?:\/\s*([A-Za-z][\w-]*)\s*)?\]\s*$/.exec(rest)
  if (annot) {
    rest = rest.slice(0, annot.index).trimEnd()
    const first = annot[1]!.toLowerCase()
    if (annot[2]) {
      level = first
      column = annot[2].toLowerCase()
    } else if (['project', 'flowie', 'hive'].includes(first)) level = first
    else column = first
  }
  let due: string | null = null
  const dueM = /(?:^|\s)due:\s*(\d{4}-\d{2}-\d{2})/i.exec(rest)
  if (dueM) {
    due = dueM[1]!
    rest = (rest.slice(0, dueM.index) + rest.slice(dueM.index + dueM[0].length)).replace(/\s{2,}/g, ' ').trim()
  }
  let owner: string | null = null
  const ownerM = /\s*(?:→|->)\s*@([A-Za-z0-9][\w.-]*)\s*$/.exec(rest)
  if (ownerM) {
    owner = ownerM[1]!
    rest = rest.slice(0, ownerM.index).trimEnd()
  }
  return { title: rest.replace(/[\s\-–—:;,]+$/, '').trim(), owner, due, level, column }
}

/**
 * An action typed as `title @owner` means `title → @owner` (#285): people leave the arrow out. A trailing
 * `@handle` (before an optional `due:` and `[level/column]`) gets the arrow; a mention inside the title stays.
 */
export function normalizeAction(text: string): string {
  const said = text.trim()
  const m = /^(.*?\S)\s+@([A-Za-z0-9][\w.-]*)((?:\s+due:\s*\d{4}-\d{2}-\d{2})?(?:\s*\[[^\]]*\])?)$/i.exec(said)
  if (!m || /(?:→|->)$/.test(m[1]!)) return said
  return `${m[1]} → @${m[2]}${m[3]}`
}

// ── the agenda ring ───────────────────────────────────────────────────────────────────────────
/**
 * The ring's arcs: updates are read fast (two minutes each), tensions and action items share what
 * is left of the meeting. Before the current stop: done; the current: now; after: next.
 */
export function agendaItems(stops: Pick<Stop, 'id' | 'kind' | 'text'>[], minutes: number, current: string | null): AgendaItem[] {
  if (!stops.length) return []
  const updates = stops.filter(s => s.kind === 'update').length
  const others = stops.length - updates
  const fast = Math.min(2, minutes / Math.max(stops.length, 1))
  const left = Math.max(minutes - updates * fast, others)
  const slow = others ? left / others : 0
  const at = current ? stops.findIndex(s => s.id === current) : -1
  return stops.map((s, i) => ({
    title: s.text,
    minutes: s.kind === 'update' ? fast : slow,
    state: at < 0 ? 'next' : i < at ? 'done' : i === at ? 'now' : 'next',
  }))
}

/** The next or previous stop's id (clamped at both ends). */
export function step(stops: Pick<Stop, 'id'>[], current: string | null, by: 1 | -1): string | null {
  if (!stops.length) return null
  const at = current ? stops.findIndex(s => s.id === current) : -1
  const next = at < 0 ? (by > 0 ? 0 : stops.length - 1) : Math.min(stops.length - 1, Math.max(0, at + by))
  return stops[next]!.id
}

// ── follow-me ─────────────────────────────────────────────────────────────────────────────────
/**
 * Where this window stands: the presenter's position while the person follows someone else who
 * presents (and the stop exists here), otherwise the person's own choice.
 */
export function followedStop(live: Pick<LiveState, 'presenter' | 'position' | 'me'> | undefined, following: boolean,
  own: string | null, stops: Pick<Stop, 'id'>[]): { stop: string | null; following: boolean } {
  const presenter = live?.presenter
  const item = live?.position?.item
  if (following && presenter && presenter !== live?.me && item && stops.some(s => s.id === item)) return { stop: item, following: true }
  return { stop: own, following: false }
}

// ── the privacy curtain ───────────────────────────────────────────────────────────────────────
/** What a curtained screen shows: nothing private. */
export function curtained<T extends { private?: boolean }>(rows: T[], curtain: boolean): T[] {
  return curtain ? rows.filter(r => !r.private) : rows
}

// ── the month grid ────────────────────────────────────────────────────────────────────────────
export function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Six weeks of days from the Monday on or before the 1st of `month` (0-11), as YYYY-MM-DD. */
export function monthGrid(year: number, month: number): string[][] {
  const first = new Date(year, month, 1)
  const back = (first.getDay() + 6) % 7
  const start = new Date(year, month, 1 - back)
  const weeks: string[][] = []
  for (let w = 0; w < 6; w++) {
    const week: string[] = []
    for (let d = 0; d < 7; d++) week.push(iso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d)))
    weeks.push(week)
  }
  return weeks
}

/** "2026-11" moved by `by` months. */
export function shiftMonth(ym: string, by: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number]
  const d = new Date(y, m - 1 + by, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function meetingsOn<T extends Pick<MeetingRow, 'start'>>(rows: T[], day: string): T[] {
  return rows.filter(r => r.start?.slice(0, 10) === day).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
}

/** The level filter: `all`, or one level key. */
export function byLevel<T extends Pick<MeetingRow, 'level'>>(rows: T[], level: string | null): T[] {
  return !level || level === 'all' ? rows : rows.filter(r => r.level === level)
}
