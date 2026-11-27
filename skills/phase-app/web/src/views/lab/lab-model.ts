// Lab operations, the parts without a screen: words and glyphs for every state, the week of the slot
// planner, the run's sections and timers, and a run's log applied locally (an optimistic write).

import type { Booking, Run, RosterStatus, Step } from '../../api/lab'
import type { GlyphName } from '../../design/Glyph'

export const STATUS_GLYPH: Record<RosterStatus, GlyphName> = {
  scheduled: 'soon', consented: 'current', completed: 'visited', 'no-show': 'not-started', withdrawn: 'none', excluded: 'none',
}

export const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'roster', label: 'Roster' },
  { id: 'slots', label: 'Slots' },
  { id: 'resources', label: 'Resources' },
  { id: 'people', label: 'People' },
] as const
export type LabTab = (typeof TABS)[number]['id'] | 'run'

export function tabOf(value: string | null): LabTab {
  return value === 'run' || TABS.some(t => t.id === value) ? (value as LabTab) : 'overview'
}

/** The Monday of the week holding `iso` (YYYY-MM-DD). */
export function weekStart(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`)
  const back = (d.getUTCDay() + 6) % 7
  d.setUTCDate(d.getUTCDate() - back)
  return d.toISOString().slice(0, 10)
}

export function plusDays(iso: string, days: number): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => plusDays(monday, i))
}

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export function dayLabel(iso: string, index: number): string {
  return `${DAY[index]} ${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.`
}

/** The bookings of one resource that touch one day, in time order. */
export function bookingsOn(list: Booking[], resource: string, day: string): Booking[] {
  const next = plusDays(day, 1)
  return list.filter(b => b.resource === resource && b.start < next && b.end > day).sort((a, b) => a.start.localeCompare(b.start))
}

/** 09:00–11:00, or with the day when a booking runs over midnight. */
export function timeRange(b: { start: string; end: string }): string {
  const same = b.start.slice(0, 10) === b.end.slice(0, 10)
  return same ? `${b.start.slice(11, 16)}–${b.end.slice(11, 16)}` : `${b.start.slice(5, 16).replace('T', ' ')}–${b.end.slice(5, 16).replace('T', ' ')}`
}

/** Steps grouped under their section headings, in order. */
export function sections(steps: Step[]): { section: string | null; steps: Step[] }[] {
  const out: { section: string | null; steps: Step[] }[] = []
  for (const s of steps) {
    const last = out[out.length - 1]
    if (last && last.section === s.section) last.steps.push(s)
    else out.push({ section: s.section, steps: [s] })
  }
  return out
}

/** mm:ss (or h:mm:ss) of a duration in milliseconds; negative durations read as overtime with a minus. */
export function clock(ms: number): string {
  const sign = ms < 0 ? '−' : ''
  const total = Math.floor(Math.abs(ms) / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${sign}${h ? `${h}:${pad(m)}` : m}:${pad(s)}`
}

export type TimerState = { state: 'idle' | 'running' | 'over' | 'stopped'; left: number }

/** A step's timer at `now`: how much is left (negative once over), from the run's timer events. */
export function timerOf(run: Run, step: Step, now: number): TimerState {
  const t = run.timers[step.id]
  const budget = (step.minutes ?? 0) * 60_000
  if (!t?.started) return { state: 'idle', left: budget }
  const end = t.stopped ? Date.parse(t.stopped) : now
  const left = budget - (end - Date.parse(t.started))
  if (t.stopped) return { state: 'stopped', left }
  return { state: left < 0 ? 'over' : 'running', left }
}

export type RunEntry = { kind: 'check' | 'uncheck' | 'note' | 'deviation' | 'timer' | 'end'; step?: string; text?: string; action?: 'start' | 'stop'; outcome?: string | null }

/** The run as it will be once the server took the entry: what the screen shows before the answer. */
export function applyEntry(run: Run, entry: RunEntry, at: string): Run {
  const next: Run = { ...run, checked: { ...run.checked }, timers: { ...run.timers }, notes: run.notes.slice(), deviations: run.deviations.slice() }
  switch (entry.kind) {
    case 'check': next.checked[entry.step!] = at; break
    case 'uncheck': delete next.checked[entry.step!]; break
    case 'note': next.notes.push({ at, text: entry.text ?? '', step: entry.step ?? null }); break
    case 'deviation': next.deviations.push({ at, text: entry.text ?? '', step: entry.step ?? null }); break
    case 'timer':
      next.timers[entry.step!] = entry.action === 'start' ? { started: at, stopped: null } : { started: run.timers[entry.step!]?.started ?? at, stopped: at }
      break
    case 'end': next.ended = { at, outcome: entry.outcome ?? null }; break
  }
  next.done = next.steps.filter(s => s.id in next.checked).length
  return next
}

/** A starter template for a lab without one: the format the area reads (## sections, - [ ] steps, (N min) timers). */
export const STARTER_TEMPLATE = `# EEG session

## Before the participant arrives
- [ ] Room ready, paradigm loaded, trigger test passed
- [ ] Consent form in the version in force

## With the participant
- [ ] Consent form signed and checked
- [ ] Cap fitted, impedances below 10 kOhm (10 min)
- [ ] Resting state, eyes closed (5 min)
- [ ] Task blocks (25 min)

## After
- [ ] Data copied, file names checked
- [ ] Equipment cleaned
`
