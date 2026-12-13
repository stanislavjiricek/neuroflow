// The mock of the meetings area (skills/phase-app/scripts/app_area_meetings.py): the same routes and
// shapes, in memory. Five meetings at three levels around the fixtures' today: a hive lab meeting at
// 10:08 (eight minutes after the end-to-end tests' clock), a project meeting not closed, a closed
// kick-off, the person's own 1:1 and a journal club. Live events, tasks from items and the close
// behave like the server: a hive write outside live sync waits in the repository's pending list,
// nothing is pushed without POST /api/push {confirm: true}. Recurring series (meeting_series.py):
// none at first; POST /api/meetings/series defines one, its dates join the list, and
// POST /api/meetings/occurrence opens, cancels, restores or changes one date. The date arithmetic is
// the least the mock needs to answer as the server does (weekly steps from the first weekday).
// Tensions are one list per level, as meetings/tensions.md (meeting_tensions.py): each for one meeting (its own,
// a series' next, or the level's next), parked ones at none; POST /api/meetings/tension adds, parks and brings.

import type { Card } from '../api/types'
import type { WireRepo } from '../api/wire'
import { parseAction } from '../views/meetings/model'
import type {
  Block, CloseResult, CloseTension, Heard, LiveEvent, LiveLine, LiveState, MeetingDetail, MeetingRow, MeetingState, Occurrence, Presence, Round, Schedule, Series,
  Settled, Stop, TaskInfo, TensionOutcome, Weekday,
} from '../views/meetings/types'
import { isoDay, type Fixtures } from './fixtures'

export interface MockHost {
  readonly fixtures: Fixtures
  readonly today: string
  emit(event: Record<string, unknown>): void
}

interface Response {
  status: number
  json: unknown
}

interface Line {
  text: string
  ref?: string
}

interface MeetingFile {
  level: string
  file: string
  title: string
  date: string | null
  duration: number
  location: string | null
  attendees: string[]
  tags: string[]
  closed: string | null
  template: string | null
  facts: string[]
  updates: Line[]
  tensions: Line[]
  actions: { text: string; done: boolean }[]
  notes: string[]
  decisions: string[]
  linked: string[]
  /** the agenda's other sections (a series' programme): heading and bullet lines */
  blocks?: { heading: string; lines: string[] }[]
  /** `cancelled:` in the frontmatter: the reason, or true */
  cancelled?: string | true | null
}

interface MockSeries {
  level: string
  slug: string
  name: string
  duration: number
  location: string | null
  agenda_template: string
  default_tags: string[]
  schedule: Schedule
}

interface Override {
  cancelled?: true
  reason?: string
  location?: string
  time?: string
}

interface Row {
  v: 1
  at: string
  kind: LiveEvent['kind']
  text?: string
  item?: string
  of?: string
  ref?: string
  on?: boolean
  outcome?: string
  who?: string
  how?: string
}

/** One line of a level's meetings/tensions.md. */
interface MockTension {
  id: string
  level: string
  text: string
  by: string | null
  date: string
  done: boolean
  draft: boolean
  project: string | null
  meeting: string | null
  series: string | null
  outcome: string | null
}

interface State {
  files: MeetingFile[]
  tensions: MockTension[]
  /** level|file → handle → rows */
  live: Record<string, Record<string, Row[]>>
  created: Record<string, string[]>
  logged: string[]
  series: MockSeries[]
  /** level|slug|date → that date's changes (meetings/series/{slug}/{date}.json) */
  overrides: Record<string, Override>
}

const states = new WeakMap<Fixtures, State>()
const HIVE = 'hive:example-lab'
const HIVE_REPO = 'example-lab/hive'
const KINDS = ['join', 'leave', 'note', 'action', 'decision', 'tension', 'goto', 'present', 'start', 'end', 'task', 'outcome', 'undo',
  'digest', 'recording', 'consent', 'heard'] as const
const HEARD_HOW = ['voice-profile', 'introduced', 'addressed'] as const
const TEXT_KINDS = ['note', 'action', 'decision', 'tension', 'digest', 'consent'] as const
const FILE_RE = /^[A-Za-z0-9][\w.-]{0,150}\.md$/
const STOP_RE = /^(?:[uta]\d{1,5}|t-[0-9a-f]{8})$/
const TENSION_RE = /^t-[0-9a-f]{8}$/
const OUTCOMES = ['decision', 'tasks', 'info', 'open'] as const
const NAMES: Record<string, string> = { jana: 'Jana Example', alex: 'Alex Example' }
const SLIDE_RE = /^(?:r\d{1,5}(?:-[a-z0-9][a-z0-9-]{0,60})?|actions(?:-\d{1,3})?)$/
const EVENT_RE = /^[A-Za-z0-9-]{1,39}:\d{1,6}$/
const REF_RE = /^(project|flowie|hive):[a-z0-9][a-z0-9-]{0,80}$/
const HANDLE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

/** The lines their own author took back (#297), and the records of tasks made from them. */
function undoneIds(events: LiveEvent[]): Set<string> {
  const out = new Set(events.filter(e => e.kind === 'undo' && e.of && e.of.split(':')[0] === e.by).map(e => e.of!))
  for (const e of events) if (e.kind === 'task' && e.of && out.has(e.of)) out.add(e.id)
  return out
}

function err(status: number, error: string, finding?: string): Response {
  return { status, json: finding ? { error, finding } : { error } }
}

function ok(json: unknown): Response {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

/** A tension's id as meeting_tensions.tension_id makes one: stable for its text, author and date (the mock hashes
 * with FNV-1a, the script with SHA-1; only the shape matters here). */
export function tensionId(text: string, by: string | null, date: string): string {
  let h = 0x811c9dc5
  for (const ch of `${text}|${by ?? ''}|${date}`) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `t-${h.toString(16).padStart(8, '0')}`
}

function entry(level: string, text: string, by: string | null, date: string, more: Partial<MockTension> = {}): MockTension {
  return { id: tensionId(text, by, date), level, text, by, date, done: false, draft: false, project: null, meeting: null, series: null, outcome: null, ...more }
}

function makeState(today: string): State {
  const day = (n: number) => isoDay(today, n)
  const files: MeetingFile[] = [
    {
      level: HIVE, file: `${day(0)}-lab-meeting.md`, title: 'Lab meeting', date: `${day(0)}T10:08:00`, duration: 45,
      location: 'Room 2.14', attendees: ['Jana', 'Alex'], tags: ['lab-meeting'], closed: null, template: 'weekly-lab',
      facts: ['Phase: data-preprocess', 'Active: Run ICA for sub-07 to sub-24'],
      updates: [
        { text: 'Ethics amendment for the second site — @alex: submitted, the board meets on the 3rd', ref: 'hive:ethics-amendment' },
        { text: 'Preprocessing review for oddball-eeg — @jana', ref: 'hive:preproc-review' },
        { text: '1:1 notes for Alex — @jana', ref: 'flowie:one-to-one' },
      ],
      tensions: [
        { text: 'Medium caps are out: order two or borrow from the second lab? — @alex', ref: 'hive:cap-sizes' },
      ],
      actions: [{ text: 'Book the EEG room for January → @alex due:' + day(7) + ' [hive]', done: false }],
      notes: [], decisions: [], linked: [],
    },
    {
      level: 'project', file: `${day(-7)}-preprocessing-check.md`, title: 'Preprocessing check', date: `${day(-7)}T14:00:00`,
      duration: 30, location: null, attendees: ['Jana', 'Alex'], tags: [], closed: null, template: null, facts: [],
      updates: [{ text: 'Validate BIDS for all 24 participants — @jana', ref: 'project:bids-validate' }],
      tensions: [],
      actions: [{ text: 'Compare the ICA labels with the lab checklist → @jana [project]', done: false }, { text: 'Share the filter settings', done: true }],
      notes: ['[14:05] Drift is gone after the 0.1 Hz high-pass'], decisions: ['High-pass at 0.1 Hz before ICA'], linked: [],
    },
    {
      level: 'project', file: `${day(-14)}-kick-off.md`, title: 'Kick-off', date: `${day(-14)}T09:00:00`, duration: 60,
      location: null, attendees: ['Jana', 'Alex'], tags: [], closed: day(-14), template: null, facts: [], updates: [], tensions: [],
      actions: [{ text: 'Set up the BIDS converter', done: true }], notes: [], decisions: ['Record at 1000 Hz'], linked: ['project:bids-validate'],
    },
    {
      level: 'flowie', file: `${day(4)}-one-to-one-alex.md`, title: '1:1 with Alex', date: `${day(4)}T09:30:00`, duration: 30,
      location: null, attendees: ['Alex'], tags: ['1on1'], closed: null, template: 'one-to-one', facts: [],
      updates: [{ text: '1:1 notes for Alex — @jana', ref: 'flowie:one-to-one' }], tensions: [], actions: [], notes: [], decisions: [], linked: [],
    },
    {
      level: HIVE, file: `${day(7)}-journal-club.md`, title: 'Journal club', date: `${day(7)}T15:00:00`, duration: 60,
      location: null, attendees: [], tags: [], closed: null, template: null, facts: [], updates: [], tensions: [], actions: [],
      notes: [], decisions: [], linked: [],
    },
  ]
  const lab = `${HIVE}|${files[0]!.file}`
  return {
    files,
    // the hive's meetings/tensions.md: one for the next meeting (the lab meeting), one parked
    tensions: [
      entry(HIVE, 'Average or mastoid reference for the ERP?', 'jana', day(-1)),
      entry(HIVE, 'Move the journal club to Thursdays?', 'alex', day(-3), { draft: true }),
    ],
    live: { [lab]: { alex: [{ v: 1, at: `${day(0)}T09:58:00Z`, kind: 'join' }, { v: 1, at: `${day(0)}T09:59:00Z`, kind: 'note', text: 'Room 2.14 is ours until 11:00' }] } },
    created: {},
    logged: [],
    series: [],
    overrides: {},
  }
}

const WEEKDAY_KEYS: Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/
const OWN_SECTIONS = ['notes', 'decisions', 'action items']

function validDay(day: unknown): day is string {
  return typeof day === 'string' && DAY_RE.test(day) && isoDay(day, 0) === day
}

/** meeting_series.dates_of: weekly steps from the first `weekday` on or after `starts`, up to `until`. */
function datesOf(s: Schedule, from: string, to: string): string[] {
  const weekday = (new Date(`${s.starts}T12:00:00Z`).getUTCDay() + 6) % 7
  const first = isoDay(s.starts, (WEEKDAY_KEYS.indexOf(s.weekday) - weekday + 7) % 7)
  const last = s.until && s.until < to ? s.until : to
  const out: string[] = []
  for (let d = first; d <= last; d = isoDay(d, 7 * s.interval)) if (d >= from) out.push(d)
  return out
}

/** meeting_series.slugify */
function seriesSlug(name: string): string {
  const slug = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug.slice(0, 60).replace(/-+$/, '') || 'meeting'
}

/** A programme as the server reads the opened file: ### sections (Updates and Tensions are stops), bullet lines. */
function programme(text: string): { blocks: { heading: string; lines: string[] }[]; updates: Line[]; tensions: Line[] } {
  const blocks: { heading: string; lines: string[] }[] = []
  const updates: Line[] = []
  const tensions: Line[] = []
  let into: string[] | Line[] | null = null
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) {
      const name = h[2]!.trim().replace(/:$/, '').toLowerCase()
      if (name === 'agenda') continue
      if (OWN_SECTIONS.includes(name)) into = null
      else if (name === 'updates') into = updates
      else if (name === 'tensions') into = tensions
      else {
        const block = { heading: h[2]!.trim(), lines: [] as string[] }
        blocks.push(block)
        into = block.lines
      }
      continue
    }
    const b = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.*?)\s*$/.exec(line)
    if (!b || !b[1] || !into) continue
    if (into === updates || into === tensions) (into as Line[]).push({ text: b[1] })
    else (into as string[]).push(b[1])
  }
  return { blocks, updates, tensions }
}

/** meeting_close.parse_item's column when an item names none: a hive meeting's inbox; elsewhere ready with an owner. */
function defaultColumn(meeting: string, owner: string | null): string {
  return meeting !== 'hive' && owner ? 'ready' : 'inbox'
}

function slugify(title: string): string {
  const slug = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (slug.length <= 40) return slug || 'task'
  let cut = slug.slice(0, 40)
  if (cut.slice(20).includes('-')) cut = cut.slice(0, cut.lastIndexOf('-'))
  return cut.replace(/-+$/, '') || 'task'
}

/** The meetings area of the mock: one instance per MockApi, its state reset with the fixtures. */
export class MeetingsMock {
  /** What this meeting's recordings still propose (the audio mock), for the close (#305). */
  waiting: ((level: string, file: string) => { waiting: unknown[]; finalizing: boolean; recorded: boolean }) | null = null

  constructor(private readonly host: MockHost) {}

  private get fx(): Fixtures {
    return this.host.fixtures
  }

  get state(): State {
    let s = states.get(this.fx)
    if (!s) {
      s = makeState(this.host.today)
      states.set(this.fx, s)
    }
    return s
  }

  /** The mock's clock: the fixtures' today at 10:00, local wall time, as the end-to-end tests pin it. */
  private now(): Date {
    const [y, m, d] = this.host.today.split('-').map(Number) as [number, number, number]
    return new Date(y, m - 1, d, 10, 0, 0)
  }

  private nowIso(): string {
    return `${this.host.today}T10:00:00Z`
  }

  private me(): string | null {
    return this.fx.context.handle
  }

  private levels(screen: boolean): { key: string; kind: 'project' | 'flowie' | 'hive'; name: string }[] {
    const out: { key: string; kind: 'project' | 'flowie' | 'hive'; name: string }[] = []
    if (this.fx.context.project) out.push({ key: 'project', kind: 'project', name: this.fx.context.project.name })
    if (this.fx.context.flowie && !screen) out.push({ key: 'flowie', kind: 'flowie', name: 'flowie' })
    for (const h of this.fx.context.hives) out.push({ key: h.key, kind: 'hive', name: h.name })
    return out
  }

  private level(key: unknown, screen: boolean): { key: string; kind: 'project' | 'flowie' | 'hive'; name: string } | Response {
    if (typeof key !== 'string' || !key) return err(400, 'name the level: project, flowie or hive:{key}')
    if (key === 'flowie' && screen) return err(403, 'the flowie is private: not on a shared screen')
    const found = this.levels(screen).find(l => l.key === key)
    return found ?? err(404, `no level '${key}' here`)
  }

  private meeting(level: string, file: unknown): MeetingFile | Response {
    if (typeof file !== 'string' || !FILE_RE.test(file) || ['tensions.md', 'flow.md', 'readme.md'].includes(file.toLowerCase())) {
      return err(400, 'file must be a meeting file name (name.md)')
    }
    return this.state.files.find(f => f.level === level && f.file === file) ?? err(404, `no meeting ${file} at ${level}`)
  }

  private column(ref: string | undefined): string | null {
    if (!ref) return null
    const [level, slug] = ref.split(':') as [string, string]
    const key = level === 'hive' ? HIVE : level
    return this.fx.boards[key]?.cards.find(c => c.slug === slug)?.column ?? null
  }

  private repo(level: string): WireRepo | undefined {
    return this.fx.sync.find(r => r.level === level)
  }

  /** A hive write outside live sync: its files join the repository's pending list. */
  private pending(level: string, files: string[]): void {
    const repo = this.repo(level)
    if (!repo) return
    repo.pending = [...new Set([...repo.pending, ...files])].sort()
    this.host.emit({ type: 'sync', ...repo })
  }

  private consent(level: string) {
    if (!level.startsWith('hive:')) return { person: false, live: false, presence: false }
    const user = this.fx.settings.user
    const list = Array.isArray(user['app_live']) ? user['app_live'] as string[] : []
    const person = list.includes(HIVE_REPO)
    return { person, live: person, presence: user['app_presence'] === 'on' }
  }

  // ── GET /api/meetings/all ──
  all(screen: boolean): Response {
    const now = this.now()
    const levels = this.levels(screen)
    const rows: MeetingRow[] = []
    const byFile = new Map<string, MeetingRow>()
    for (const f of this.state.files) {
      const lv = levels.find(l => l.key === f.level)
      if (!lv) continue
      const start = f.date ? new Date(f.date) : null
      const end = start ? new Date(start.getTime() + f.duration * 60000) : null
      const state: MeetingState = f.closed ? 'closed' : !start ? 'undated' : start <= now && now < end! ? 'now' : start > now ? 'upcoming' : 'not-closed'
      const row: MeetingRow = {
        file: f.file, title: f.title, date: f.date, duration: f.duration, location: f.location, tags: f.tags, closed: f.closed,
        template: f.template, attendees: f.attendees, live: !!this.state.live[`${f.level}|${f.file}`], level: f.level,
        level_kind: lv.kind, level_name: lv.name, private: lv.kind === 'flowie', start: f.date ? f.date.slice(0, 16) : null,
        minutes: f.duration, starts_in: start && state === 'upcoming' ? Math.round((start.getTime() - now.getTime()) / 1000) : null, state,
        series: null, occurrence: null, cancelled: false, reason: null,
      }
      rows.push(row)
      byFile.set(`${f.level}|${f.file}`, row)
    }
    const seriesList: Series[] = []
    for (const s of this.state.series) {
      const lv = levels.find(l => l.key === s.level)
      if (!lv) continue // a shared screen never sees a flowie series
      seriesList.push({
        level: s.level, level_kind: lv.kind, level_name: lv.name, private: lv.kind === 'flowie', slug: s.slug, name: s.name,
        duration: s.duration, location: s.location, agenda_template: s.agenda_template, tags: s.default_tags, schedule: s.schedule,
      })
      for (const day of datesOf(s.schedule, isoDay(this.host.today, -14), isoDay(this.host.today, 60))) {
        const occ = this.occurrence(s, day)
        const row = occ.file ? byFile.get(`${s.level}|${occ.file}`) : undefined
        if (row) {
          Object.assign(row, { series: s.slug, occurrence: day })
          if (occ.cancelled) Object.assign(row, { state: 'cancelled', cancelled: true, reason: occ.reason, starts_in: null })
          continue
        }
        const start = new Date(`${occ.start}:00`)
        const end = new Date(start.getTime() + occ.duration * 60000)
        const state: MeetingState = occ.cancelled ? 'cancelled' : start <= now && now < end ? 'now' : start > now ? 'upcoming' : 'past'
        rows.push({
          file: null, title: s.name, date: `${occ.start}:00`, duration: occ.duration, location: occ.location, tags: s.default_tags,
          closed: null, template: s.slug, attendees: [], live: false, level: s.level, level_kind: lv.kind, level_name: lv.name,
          private: lv.kind === 'flowie', start: occ.start, minutes: occ.duration,
          starts_in: state === 'upcoming' ? Math.round((start.getTime() - now.getTime()) / 1000) : null, state,
          series: s.slug, occurrence: day, cancelled: occ.cancelled, reason: occ.reason,
        })
      }
    }
    const upcoming = rows.filter(r => r.state === 'now' || r.state === 'upcoming').sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
    const next = upcoming[0] ?? null
    if (next && next.state === 'upcoming') next.state = 'next'
    const order: Record<string, number> = { now: 0, next: 1, 'not-closed': 2 }
    const head = rows.filter(r => r.state in order).sort((a, b) => order[a.state]! - order[b.state]! || (a.start ?? '').localeCompare(b.start ?? ''))
    const pad = (n: number) => String(n).padStart(2, '0')
    const stamp = `${this.host.today}T${pad(now.getHours())}:${pad(now.getMinutes())}`
    const ahead = rows.filter(r => !(r.state in order) && (r.start ?? '') > stamp).sort((a, b) => a.start!.localeCompare(b.start!))
    const rest = rows.filter(r => !(r.state in order) && (r.start ?? '') <= stamp).sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''))
    return ok({
      now: `${stamp}:00`,
      levels, meetings: [...head, ...ahead, ...rest], series: seriesList,
      next: next ? { level: next.level, file: next.file, title: next.title, start: next.start, minutes: next.minutes, state: next.state, series: next.series, occurrence: next.occurrence } : null,
    })
  }

  /** The file's lines as the server numbers them: frontmatter, then Agenda, Updates, Tensions, Notes, Decisions, Action Items. */
  private numbered(f: MeetingFile) {
    let line = 12 + f.attendees.length * 2
    const status = f.facts.map(text => ({ text, line: line++ }))
    line += 2
    const updates = f.updates.map(u => ({ ...u, line: line++ }))
    line += 2
    const tensions = f.tensions.map(t => ({ ...t, line: line++ }))
    line += 3 + f.notes.length + 2 + f.decisions.length + 2
    const actions = f.actions.map(a => ({ ...a, line: line++ }))
    return { status, updates, tensions, actions }
  }

  private stop(f: MeetingFile, kind: 'update' | 'tension', l: Line & { line: number }): Stop {
    const m = /^\[(project|flowie|hive):([a-z0-9-]+)\]/.exec(l.ref ? `[${l.ref}]` : '')
    const owner = /\s[—-]\s*@([A-Za-z0-9][\w.-]*)/.exec(l.text)
    const stop: Stop = { id: `${kind[0]}${l.line}`, kind, line: l.line, text: l.text, owner: owner ? owner[1]! : null, private: false }
    if (m) {
      const column = this.column(l.ref)
      Object.assign(stop, { ref: l.ref, task_level: m[1], slug: m[2], column, note: column ? null : `no task ${m[2]} at ${m[1]} level (renamed or removed?)` })
    }
    stop.private = stop.task_level === 'flowie' && !f.level.startsWith('flowie')
    return stop
  }

  /** The agenda as rounds, as app_area_meetings.rounds_of reads the file: Project status, Updates by person (names
   * from the roster), Tensions, then the programme's other sections; a `|` line is a table row. */
  private rounds(f: MeetingFile, n: ReturnType<MeetingsMock['numbered']>): Round[] {
    const priv = (ref?: string) => !!ref?.startsWith('flowie:') && !f.level.startsWith('flowie')
    const bullet = (l: Line & { line: number }): Block => {
      const owner = /\s[—-]\s*@([A-Za-z0-9][\w.-]*)\s*/.exec(l.text)
      const b: Block = { type: 'bullet', text: l.text, line: l.line, private: priv(l.ref), depth: 0, owner: owner ? owner[1]! : null }
      if (l.ref) Object.assign(b, { ref: l.ref, task_level: l.ref.split(':')[0], column: this.column(l.ref) })
      return b
    }
    const out: Round[] = []
    let line = 9000
    if (n.status.length) out.push({ id: `r${n.status[0]!.line - 1}`, line: n.status[0]!.line - 1, heading: 'Project status', kind: 'round', minutes: null,
      blocks: n.status.map(s => ({ type: 'bullet', text: s.text, line: s.line, private: false, depth: 0 })), people: [] })
    if (n.updates.length) {
      const blocks = n.updates.map(bullet)
      const people: Round['people'] = []
      for (const b of blocks) {
        const handle = b.owner ?? null
        let p = people.find(x => x.handle === handle)
        if (!p) people.push(p = { handle, name: handle ? NAMES[handle] ?? `@${handle}` : '', blocks: [] })
        p.blocks.push(b)
      }
      out.push({ id: `r${n.updates[0]!.line - 1}`, line: n.updates[0]!.line - 1, heading: 'Updates', kind: 'update', minutes: null, blocks, people })
    }
    if (n.updates.length || n.tensions.length) {
      const at = n.tensions[0] ? n.tensions[0].line - 1 : (n.updates.at(-1)?.line ?? 0) + 2
      out.push({ id: `r${at}`, line: at, heading: 'Tensions', kind: 'tension', minutes: null, blocks: n.tensions.map(bullet), people: [] })
    }
    for (const b of f.blocks ?? []) {
      const head = /^\s*(?:\d{1,2}\s*[.)]\s*)?(.*?)(?:\s*\((\d{1,3})\s*min\))?\s*:?\s*$/.exec(b.heading)!
      const at = line++
      const blocks: Block[] = []
      let table: Block | null = null
      for (const text of b.lines) {
        const l = line++
        if (text.trim().startsWith('|')) {
          const cells = text.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
          if (cells.every(c => !c || /^:?-{2,}:?$/.test(c))) continue
          if (!table) blocks.push(table = { type: 'table', text: '', line: l, private: false, rows: [] })
          table.rows!.push(cells)
          continue
        }
        table = null
        const bold = /^\*\*(.+?)\*\*\s*$/.exec(text.trim())
        blocks.push(bold ? { type: 'bold', text: bold[1]!, line: l, private: false } : { type: 'bullet', text, line: l, private: false, depth: 0 })
      }
      out.push({ id: `r${at}`, line: at, heading: head[1]!, kind: 'round', minutes: head[2] ? Number(head[2]) : null, blocks, people: [] })
    }
    return out
  }

  // ── the level's tensions (meeting_tensions.assign) ──
  /** Each open, unparked tension's meeting: its own while open (or not made yet); after its meeting closed, the next
   * of the same series; a series' next; else the level's next meeting dated on or after the tension. */
  private targets(level: string): Map<string, string | null> {
    const open = this.state.files.filter(f => f.level === level && !f.closed && !f.cancelled && f.date)
      .sort((a, b) => a.date!.localeCompare(b.date!))
    const out = new Map<string, string | null>()
    for (const e of this.state.tensions.filter(t => t.level === level && !t.done && !t.draft)) {
      if (e.meeting) {
        const own = this.state.files.find(f => f.level === level && f.file === `${e.meeting}.md`)
        if (!own || (!own.closed && !own.cancelled)) {
          out.set(e.id, `${e.meeting}.md`)
          continue
        }
        const series = e.series ?? own.template
        out.set(e.id, open.find(f => f.date! > (own.date ?? '') && (!series || f.template === series))?.file ?? null)
        continue
      }
      out.set(e.id, open.find(f => f.date!.slice(0, 10) >= e.date && (!e.series || f.template === e.series))?.file ?? null)
    }
    return out
  }

  private tensionsHere(level: string, file: string): MockTension[] {
    const at = this.targets(level)
    return this.state.tensions.filter(t => at.get(t.id) === file)
  }

  private people(): { handle: string; name: string }[] {
    if (!this.fx.context.hives.length) return []
    return Object.entries(NAMES).map(([handle, name]) => ({ handle, name })).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  }

  private wire(e: MockTension) {
    const { level: _level, ...rest } = e
    return { ...rest, line: this.state.tensions.filter(t => t.level === e.level).indexOf(e) + 3 }
  }

  // ── POST /api/meetings/tension ──
  tension(data: Record<string, unknown>, screen: boolean): Response {
    const lv = this.level(data['level'], screen)
    if ('status' in lv) return lv
    const action = data['action'] ?? 'add'
    if (action !== 'add' && action !== 'park' && action !== 'bring') return err(400, 'action is add, park or bring')
    if (screen && action !== 'add') return err(403, 'not on a shared screen: park a tension from your own window')
    let stem: string | null = null
    if (data['file'] !== undefined && data['file'] !== null) {
      const f = this.meeting(lv.key, data['file'])
      if ('status' in f) return f
      stem = f.file.replace(/\.md$/, '')
    }
    let e: MockTension | undefined
    if (action === 'add') {
      const raw = data['text']
      if (typeof raw !== 'string' || /[\x00-\x1f]/.test(raw.trim())) return err(400, 'text must be one line')
      const text = raw.split(/\s+/).filter(Boolean).join(' ')
      if (!text || text.length > 300) return err(400, 'text must be one line of 1-300 characters')
      if (/\s*\[(draft|(?:project|meeting|series):[^\]\s]{1,120})\]\s*$/.test(text) || /\s+[—–-]\s*@[A-Za-z0-9][\w.-]*(?:\s+\d{4}-\d{2}-\d{2})?\s*$/.test(text)) {
        return err(400, 'text must not end with a [tag] or an @handle')
      }
      const draft = data['draft'] === true
      const series = typeof data['series'] === 'string' && !draft && !stem ? data['series'] : null
      const project = lv.kind !== 'project' ? this.fx.context.project?.card ?? null : null
      const fresh = entry(lv.key, text, this.me(), this.host.today, { draft, meeting: draft ? null : stem, series, project })
      e = this.state.tensions.find(t => t.id === fresh.id)
      if (e) return ok({ level: lv.key, action, tension: this.wire(e), sync: 'none', needs_push: false })
      this.state.tensions.push(e = fresh)
    } else {
      const id = data['id']
      if (typeof id !== 'string' || !TENSION_RE.test(id)) return err(400, 'id is a tension id (t- and 8 hex digits)')
      e = this.state.tensions.find(t => t.level === lv.key && t.id === id)
      if (!e) return err(404, `no tension ${id}`, `no tension ${id}`)
      if (e.done) return err(409, `tension ${id} is ticked already: ${e.outcome ?? 'done'}`, `tension ${id} is ticked already`)
      if (action === 'park') Object.assign(e, { draft: true, meeting: null, series: null })
      else Object.assign(e, { draft: false, ...(stem ? { meeting: stem, series: null } : {}) })
    }
    return ok({ level: lv.key, action, tension: this.wire(e), ...this.wroteLive(lv.key, ['meetings/tensions.md']) })
  }

  /** A hive write in the category `live`: synced at once with the live-sync consent, else it waits for a push. */
  private wroteLive(level: string, paths: string[]): { sync: 'live' | 'pending' | 'local' | 'private' | 'none'; needs_push: boolean } {
    if (level.startsWith('hive:') && this.consent(level).live) {
      this.host.emit({ type: 'meeting', level, changed: paths, removed: [] })
      return { sync: 'live', needs_push: false }
    }
    return this.wrote(level, paths)
  }

  // ── GET /api/meetings/detail ──
  detail(levelKey: string | null, file: string | null, screen: boolean): Response {
    const lv = this.level(levelKey, screen)
    if ('status' in lv) return lv
    const f = this.meeting(lv.key, file)
    if ('status' in f) return f
    const n = this.numbered(f)
    let stops: Stop[] = [...n.updates.map(u => this.stop(f, 'update', u)), ...n.tensions.map(t => this.stop(f, 'tension', t))]
    let items: Stop[] = n.actions.map(a => {
      const p = parseAction(a.text)
      const level = p.level ?? lv.kind
      return {
        id: `a${a.line}`, kind: 'action', line: a.line, done: a.done, text: a.text, title: p.title || a.text, owner: p.owner,
        due: p.due, task_level: level, column: p.column ?? defaultColumn(lv.kind, p.owner), problem: null, private: level === 'flowie' && lv.kind !== 'flowie',
      }
    })
    // the one list of tensions (#286): this meeting's entries after the agenda's own lines; an agenda line that only
    // copies an entry is that entry
    const entries = this.tensionsHere(lv.key, f.file)
    const copies = new Set(entries.flatMap(e => [e.text.toLowerCase(), ...(e.by ? [`${e.text} — @${e.by}`.toLowerCase(), `${e.text} - @${e.by}`.toLowerCase()] : [])]))
    stops = stops.filter(x => !(x.kind === 'tension' && !x.ref && copies.has(x.text.toLowerCase())))
    stops.push(...entries.map(e => ({ id: e.id, kind: 'tension' as const, line: 0, text: e.text, by: e.by, date: e.date, owner: null, entry: true, private: false })))
    let rounds = this.rounds(f, n)
    if (entries.length) {
      const blocks: Block[] = entries.map(e => ({ type: 'bullet', text: e.text, depth: 0, line: 0, key: e.id, tension: e.id, by: e.by, owner: null, private: false }))
      const round = rounds.find(r => r.kind === 'tension')
      if (!round) rounds.push({ id: 'r0', line: 0, heading: 'Tensions', kind: 'tension', minutes: null, blocks, people: [] })
      else round.blocks = [...round.blocks.filter(b => !(b.type === 'bullet' && !b.ref && copies.has(b.text.toLowerCase()))), ...blocks]
    }
    let agenda = f.facts.length ? [{ heading: 'Project status', lines: f.facts.map(text => ({ text, private: false })) }] : []
    agenda = [...agenda, ...(f.blocks ?? []).map(b => ({ heading: b.heading, lines: b.lines.map(text => ({ text, private: false })) }))]
    const s = this.state.series.find(x => x.level === lv.key && x.slug === f.template)
    const day = f.date?.slice(0, 10) ?? ''
    const ofSeries = !!s && datesOf(s.schedule, day, day).length === 1
    let linked = f.linked
    if (screen) {
      stops = stops.filter(s => !s.private)
      items = items.filter(i => !i.private)
      agenda = agenda.map(b => ({ ...b, lines: b.lines.filter(x => !x.private) }))
      rounds = rounds.map(r => ({ ...r, blocks: r.blocks.filter(b => !b.private), people: r.people.map(p => ({ ...p, blocks: p.blocks.filter(b => !b.private) })).filter(p => p.blocks.length || p.handle) }))
      linked = linked.filter(r => !r.startsWith('flowie:'))
    }
    const detail: MeetingDetail = {
      series: ofSeries ? s!.slug : null, occurrence: ofSeries ? day : null, cancelled: !!f.cancelled,
      reason: typeof f.cancelled === 'string' ? f.cancelled : null,
      level: lv.key, level_kind: lv.kind, level_name: lv.name, file: f.file, title: f.title, date: f.date,
      start: f.date ? f.date.slice(0, 16) : null, minutes: f.duration, location: f.location, attendees: f.attendees, tags: f.tags,
      closed: f.closed, template: f.template, live: !!this.state.live[`${f.level}|${f.file}`], private: lv.kind === 'flowie',
      stops: [...stops, ...items.filter(i => !i.done)], agenda, rounds, items, notes: f.notes, decisions: f.decisions,
      parked: f.closed ? [] : this.state.tensions.filter(t => t.level === lv.key && t.draft && !t.done).map(t => ({ id: t.id, text: t.text, by: t.by, date: t.date })),
      people: this.people(), linked_tasks: linked, can_live: lv.kind === 'hive', screen,
    }
    return ok(detail)
  }

  // ── live ──
  private events(level: string, file: string): LiveEvent[] {
    const logs = this.state.live[`${level}|${file}`] ?? {}
    const out: LiveEvent[] = []
    for (const [by, rows] of Object.entries(logs)) {
      rows.forEach((row, i) => {
        const e: LiveEvent = { id: `${by}:${i + 1}`, by, at: row.at, kind: row.kind }
        for (const k of ['text', 'item', 'of', 'ref', 'who', 'how'] as const) if (typeof row[k] === 'string') e[k] = row[k]
        if (typeof row.on === 'boolean') e.on = row.on
        out.push(e)
      })
    }
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.by.localeCompare(b.by) || Number(a.id.split(':')[1]) - Number(b.id.split(':')[1]))
  }

  /** app_area_meetings.merge_live, step for step. */
  merge(events: LiveEvent[]): Omit<LiveState, 'level' | 'file' | 'meeting' | 'available' | 'me' | 'consent' | 'events' | 'task_info'> {
    const here: Record<string, boolean> = {}
    const presenting: Record<string, boolean> = {}
    const positions: Record<string, { item: string; at: string }> = {}
    const tasks: Record<string, string> = {}
    const made: Record<string, string[]> = {}
    let started: string | null = null
    let ended: string | null = null
    const lists: Record<string, LiveLine[]> = { note: [], action: [], decision: [], tension: [], digest: [] }
    let recording = null as { by: string; since: string } | null
    const consents: { who: string; by: string; answer: 'yes' | 'no'; how: 'tap' | 'voice'; at: string }[] = []
    const heard = new Map<string, Heard>()
    // a line its own author took back (#297), and the record of a task made from it
    const undone = undoneIds(events)
    const all = events
    events = events.filter(e => !undone.has(e.id) && e.kind !== 'undo')
    const settled: Record<string, Settled> = {}
    for (const e of events) {
      if (e.kind === 'outcome' && e.of && (OUTCOMES as readonly string[]).includes(e.outcome ?? '')) {
        settled[e.of] = { id: e.id, by: e.by, at: e.at, outcome: e.outcome as Settled['outcome'], ...(e.text ? { text: e.text } : {}) }
        continue
      }
      if (e.kind === 'join') here[e.by] = true
      else if (e.kind === 'leave') { here[e.by] = false; presenting[e.by] = false }
      else if (e.kind === 'present') presenting[e.by] = e.on !== false
      else if (e.kind === 'goto' && e.item) positions[e.by] = { item: e.item, at: e.at }
      else if (e.kind === 'start') { started = started ?? e.at; ended = null }
      else if (e.kind === 'end') ended = e.at
      else if (e.kind === 'recording') recording = e.on === false ? (recording?.by === e.by ? null : recording) : { by: e.by, since: e.at }
      else if (e.kind === 'consent' && (e.text === 'yes' || e.text === 'no')) {
        const who = e.who ?? e.by
        consents.push({ who, by: e.by, answer: e.text, how: who === e.by ? 'tap' : 'voice', at: e.at })
      } else if (e.kind === 'heard' && e.who) {
        const key = e.who.toLowerCase()
        const was = heard.get(key)
        if (!was || e.how === 'voice-profile' || was.how !== 'voice-profile') {
          heard.set(key, { who: e.who, how: (e.how ?? 'introduced') as Heard['how'], by: e.by, since: was?.since ?? e.at })
        }
      }
      else if (e.kind === 'task' && e.of && e.ref) {
        tasks[e.of] = e.ref
        made[e.of] = [...(made[e.of] ?? []), e.ref]
      } else if (e.kind in lists && e.text) lists[e.kind]!.push({ id: e.id, by: e.by, at: e.at, text: e.text, ...(e.of ? { of: e.of } : {}) })
    }
    const on = Object.keys(presenting).filter(h => presenting[h])
    const lastPresent = (h: string) => events.filter(e => e.by === h && e.kind === 'present').map(e => e.at).sort().pop() ?? ''
    const presenter = on.length ? on.reduce((a, b) => (lastPresent(b) > lastPresent(a) ? b : a)) : null
    const taskEvents = Object.fromEntries(events.filter(e => e.kind === 'task' && e.of).map(e => [e.of!, e.id]))
    for (const row of lists['action']!) {
      row.task = tasks[row.id] ?? null
      if (row.task) row.task_event = taskEvents[row.id] ?? null
    }
    for (const row of lists['tension']!) {
      row.tasks = made[row.id] ?? []
      row.task = tasks[row.id] ?? null
    }
    // what each tension came to (#288): its tasks, and the decisions and actions said while it was talked about
    const outcomes: Record<string, TensionOutcome> = {}
    const legacy = new Set(lists['tension']!.map(t => t.id))
    const of = (id: string) => (outcomes[id] ??= { tasks: [], decisions: [], actions: [] })
    for (const [id, refs] of Object.entries(made)) if ((id.startsWith('t') && STOP_RE.test(id)) || legacy.has(id)) of(id).tasks = [...new Set(refs)]
    for (const row of lists['decision']!) if (row.of) of(row.of).decisions.push(row)
    for (const row of lists['action']!) {
      if (!row.of) continue
      const got = of(row.of)
      got.actions.push(row)
      // an action said about it became a task
      if (row.task && !got.tasks.includes(row.task)) got.tasks.push(row.task)
    }
    return {
      here: Object.keys(here).filter(h => here[h]).sort(), presenter, position: presenter ? positions[presenter] ?? null : null, positions,
      state: ended ? 'ended' : started ? 'running' : 'idle', started, ended,
      notes: lists['note']!, actions: lists['action']!, decisions: lists['decision']!, tensions: lists['tension']!, tasks, made, outcomes, settled,
      made_by: Object.fromEntries(events.filter(e => e.kind === 'task' && e.ref).map(e => [e.ref!, { event: e.id, by: e.by }])),
      undone: [...undone].filter(id => all.some(e => e.id === id)).length,
      digest: lists['digest']!, recording, consents,
      heard: [...heard.values()].sort((a, b) => a.since.localeCompare(b.since)),
    }
  }

  live(levelKey: string | null, file: string | null, screen: boolean): Response {
    const lv = this.level(levelKey, screen)
    if ('status' in lv) return lv
    const f = this.meeting(lv.key, file)
    if ('status' in f) return f
    const base = { level: lv.key, file: f.file, me: this.me(), consent: this.consent(lv.key) }
    if (lv.kind !== 'hive') return ok({ ...base, available: false, events: [], ...this.merge([]), task_info: {} })
    const events = this.events(lv.key, f.file)
    const merged = this.merge(events)
    return ok({ ...base, meeting: f.file.replace(/\.md$/, ''), available: true, events: events.slice(-500), ...merged, task_info: this.taskInfo(Object.values(merged.made).flat()) })
  }

  /** Each task a meeting names, as its board has it now, or `missing`. */
  private taskInfo(refs: string[]): Record<string, TaskInfo> {
    const out: Record<string, TaskInfo> = {}
    for (const ref of new Set(refs)) {
      const [level, slug] = ref.split(':') as [string, string]
      const card = this.fx.boards[level === 'hive' ? HIVE : level]?.cards.find(c => c.slug === slug)
      out[ref] = card ? { level, title: card.title, owner: card.owner ?? null, column: card.column, missing: false } : { level, missing: true }
    }
    return out
  }

  /** Appends one row to `handle`'s own file (the person's, or another's in a test hook). */
  append(level: string, f: MeetingFile, handle: string, row: Row): Response {
    const key = `${level}|${f.file}`
    const logs = this.state.live[key] ?? (this.state.live[key] = {})
    const rows = logs[handle] ?? (logs[handle] = [])
    rows.push(row)
    const stem = f.file.replace(/\.md$/, '')
    const own = handle === this.me()
    const live = this.consent(level).live
    if (own && !live) this.pending(level, [`app/live/${stem}/${handle}.jsonl`])
    this.host.emit({ type: 'meeting', level, live: stem, by: handle, events: [row], reset: false })
    return ok({ event: { id: `${handle}:${rows.length}`, by: handle, ...row }, sync: live || !own ? 'live' : 'pending', needs_push: own && !live })
  }

  postLive(data: Record<string, unknown>, screen: boolean, as?: string): Response {
    const lv = this.level(data['level'], screen)
    if ('status' in lv) return lv
    const f = this.meeting(lv.key, data['file'])
    if ('status' in f) return f
    if (lv.kind !== 'hive') return err(400, 'live meetings are team meetings: a hive meeting (/meeting --live works at every level)')
    if (f.closed) return err(409, 'this meeting is closed')
    const kind = data['kind']
    if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind) || kind === 'task') {
      return err(400, `kind is one of ${KINDS.filter(k => k !== 'task').join(', ')}`)
    }
    // one list of tensions (#286): a live tension is a line of tensions.md, for this meeting
    if (kind === 'tension') return this.tension({ level: lv.key, file: f.file, text: data['text'] }, screen)
    const row: Row = { v: 1, at: this.nowIso(), kind: kind as Row['kind'] }
    if ((TEXT_KINDS as readonly string[]).includes(kind)) {
      const text = data['text']
      if (typeof text !== 'string' || !text.trim() || text.trim().length > 1000 || /[\x00-\x1f]/.test(text.trim())) {
        return err(400, 'text must be one line of 1-1000 characters')
      }
      row.text = text.trim()
      if (kind === 'consent' && row.text !== 'yes' && row.text !== 'no') return err(400, 'a consent is yes or no')
      const of = data['of']
      if (of !== undefined && of !== null) {
        if (typeof of !== 'string' || !(STOP_RE.test(of) || /^r\d{1,5}$/.test(of) || EVENT_RE.test(of))) return err(400, 'of must be an agenda stop, a round or a live event id')
        row.of = of
      }
    } else if (kind === 'goto') {
      if (typeof data['item'] !== 'string' || !(STOP_RE.test(data['item']) || SLIDE_RE.test(data['item']))) return err(400, 'item must be an agenda stop id (u12, t14, a20) or a projector slide (r12, r12-ana)')
      row.item = data['item']
    } else if (kind === 'present' || kind === 'recording') row.on = data['on'] !== false
    else if (kind === 'heard') {
      const who = data['who']
      if (typeof who !== 'string' || !who.trim().replace(/^@/, '') || who.length > 80) return err(400, 'who is the handle or the name heard')
      if (!(HEARD_HOW as readonly unknown[]).includes(data['how'])) return err(400, `how is one of ${HEARD_HOW.join(', ')}`)
      row.who = who.trim().replace(/^@/, '')
      row.how = data['how'] as string
    }
    else if (kind === 'outcome') {
      const of = data['of']
      if (typeof of !== 'string' || !((STOP_RE.test(of) && of.startsWith('t')) || EVENT_RE.test(of))) return err(400, 'of must be the tension an outcome is for')
      if (!(OUTCOMES as readonly unknown[]).includes(data['outcome'])) return err(400, `outcome is one of ${OUTCOMES.join(', ')}`)
      row.of = of
      row.outcome = data['outcome'] as string
      const text = data['text']
      if (data['outcome'] === 'decision' && typeof text === 'string' && text.trim()) row.text = text.split(/\s+/).filter(Boolean).join(' ').slice(0, 500)
    } else if (kind === 'undo') return this.undo(lv.key, f, data['of'], as)
    const handle = as ?? this.me()
    if (!handle) return err(409, 'no roster handle: set flowie_handle in ~/.neuroflow/user.yaml (/flowie) to take part live')
    const answer = this.append(lv.key, f, handle, row)
    if (kind !== 'action' || answer.status !== 200 || as) return answer
    // an action with an owner is that person's task at once, in the hive inbox (#285)
    const p = parseAction(row.text!)
    const body = answer.json as Record<string, unknown> & { event: { id: string } }
    if (p.due === null && /(?:^|\s)due:/i.test(row.text!)) return ok({ ...body, task_error: `due is not YYYY-MM-DD: ${row.text}` })
    if (!p.owner) return answer
    const tension = row.of ? this.tensionsHere(lv.key, f.file).find(t => t.id === row.of)?.text ?? row.of : null
    const made = this.task({
      level: lv.key, file: f.file, item: body.event.id, title: p.title, owner: p.owner, ...(p.due ? { due: p.due } : {}),
      ...(tension ? { meeting_note: `from the tension: ${tension}`.slice(0, 300) } : {}),
    }, screen)
    return ok(made.status === 200 ? { ...body, task: made.json } : { ...body, task_error: (made.json as { error: string }).error })
  }

  /** Takes back one of the person's own live lines (#297); a hive task it made goes to the archive. */
  undo(level: string, f: MeetingFile, of: unknown, as?: string): Response {
    const me = as ?? this.me()
    if (typeof of !== 'string' || !EVENT_RE.test(of)) return err(400, 'of must be a live line\'s id (handle:number)')
    if (of.split(':')[0] !== me) return err(403, 'you can take back only your own lines')
    const events = this.events(level, f.file)
    const target = events.find(e => e.id === of)
    if (!target || !['note', 'action', 'decision', 'outcome', 'task', 'digest'].includes(target.kind)) return err(404, 'no such line of yours in this meeting')
    if (undoneIds(events).has(of)) return err(409, 'that line was taken back already')
    const refs = target.kind === 'task' && target.ref ? [target.ref] : events.filter(e => e.kind === 'task' && e.of === of && e.ref).map(e => e.ref!)
    const answer = this.append(level, f, me!, { v: 1, at: this.nowIso(), kind: 'undo', of })
    const archived: string[] = []
    for (const ref of refs) {
      const [kind, slug] = ref.split(':') as [string, string]
      const card = kind === 'hive' ? this.fx.boards[HIVE]?.cards.find(c => c.slug === slug) : undefined
      if (card && card.column !== 'archive') {
        card.column = 'archive'
        archived.push(ref)
      }
    }
    return ok({ ...(answer.json as object), archived })
  }

  // ── POST /api/meetings/task ──
  task(data: Record<string, unknown>, screen: boolean): Response {
    const mlv = this.level(data['level'], screen)
    if ('status' in mlv) return mlv
    const f = this.meeting(mlv.key, data['file'])
    if ('status' in f) return f
    // a hive meeting's task goes to that hive's inbox and nowhere else (#289)
    const tlv = mlv.kind === 'hive' ? mlv : this.level(data['task_level'] ?? mlv.key, screen)
    if ('status' in tlv) return tlv
    const title = data['title']
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200 || /[\x00-\x1f]/.test(title.trim())) {
      return err(400, 'title must be one line of 1-200 characters')
    }
    const item = data['item']
    if (item !== undefined && item !== null && (typeof item !== 'string' || !(STOP_RE.test(item) || EVENT_RE.test(item)))) {
      return err(400, 'item must be an agenda stop or a live event id')
    }
    const mi = data['meeting_item']
    if (mi !== undefined && mi !== '' && mi !== 'update' && mi !== 'tension') return err(409, 'meeting_item is update or tension', 'meeting_item is update or tension')
    const owner = typeof data['owner'] === 'string' && data['owner'] ? String(data['owner']).replace(/^@/, '') : null
    if (owner && !HANDLE_RE.test(owner)) return err(409, `owner '${owner}' is not a roster handle`, `owner '${owner}' is not a roster handle`)
    const due = typeof data['due'] === 'string' && data['due'] ? data['due'] : null
    if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return err(409, `due '${due}' is not YYYY-MM-DD`, `due '${due}' is not YYYY-MM-DD`)
    const board = this.fx.boards[tlv.key]
    if (!board) return err(404, `no level ${tlv.key}`)
    // elsewhere an owner means the meeting decided who does it: ready (#282)
    const column = mlv.kind === 'hive' ? 'inbox' : typeof data['column'] === 'string' ? data['column'] : owner ? 'ready' : 'inbox'
    let slug = slugify(title.trim())
    for (let i = 2; board.cards.some(c => c.slug === slug); i++) slug = `${slugify(title.trim())}-${i}`
    const card: Card & { own: boolean } = {
      slug, folder: column, column, title: title.trim(), owner, due, project: tlv.kind === 'project' ? null : this.fx.context.project?.card ?? null,
      own: owner === this.me(), ...(mi ? { meeting_item: mi as 'update' | 'tension' } : {}),
      ...(typeof data['meeting_note'] === 'string' && data['meeting_note'] ? { meeting_note: data['meeting_note'] } : {}),
    }
    board.cards.push(card)
    this.fx.notes[slug] = `From meeting "${f.title}" (${(f.date ?? '').slice(0, 10)}).`
    const path = `tasks/${column}/${slug}.md`
    const sync = tlv.kind === 'hive' ? 'pending' : tlv.kind === 'flowie' ? 'private' : 'local'
    if (sync === 'pending') this.pending(tlv.key, [path])
    this.host.emit({ type: 'board', level: tlv.key, changed: [slug], removed: [] })
    const ref = `${tlv.kind}:${slug}`
    if (typeof item === 'string' && mlv.kind === 'hive' && this.state.live[`${mlv.key}|${f.file}`] && tlv.kind !== 'flowie' && this.me()) {
      this.append(mlv.key, f, this.me()!, { v: 1, at: this.nowIso(), kind: 'task', of: item, ref })
    }
    const changed = ['title', ...(owner ? ['owner'] : []), ...(due ? ['due'] : []), ...(mi ? ['meeting_item'] : []), ...(data['meeting_note'] ? ['meeting_note'] : []), ...(card.project && tlv.kind !== 'project' ? ['project'] : [])].sort()
    return ok({ level: tlv.kind, action: 'add', slug, path, column, changed, committed: null, needs_push: sync === 'pending', owner, notes: [], sync, ref, task_level: tlv.key })
  }

  // ── POST /api/meetings/close ──
  close(data: Record<string, unknown>, screen: boolean): Response {
    if (screen) return err(403, 'not on a shared screen: close the meeting from your own window')
    const lv = this.level(data['level'], screen)
    if ('status' in lv) return lv
    const f = this.meeting(lv.key, data['file'])
    if ('status' in f) return f
    const write = data['write'] === true
    for (const field of ['done', 'back']) {
      const refs = data[field] ?? []
      if (!Array.isArray(refs) || refs.some(r => typeof r !== 'string' || !REF_RE.test(r))) return err(400, `${field} must list reported tasks as level:slug`)
    }
    const live = lv.kind === 'hive' ? this.merge(this.events(lv.key, f.file)) : this.merge([])
    // the tensions a close gives an outcome (#286): this meeting's entries, and an older app's live `t:` lines
    const list: CloseTension[] = [
      ...this.tensionsHere(lv.key, f.file).map(e => ({ id: e.id, text: e.text, by: e.by, legacy: false, tasks: live.outcomes[e.id]?.tasks ?? [], decisions: (live.outcomes[e.id]?.decisions ?? []).map(d => d.text), settled: live.settled[e.id] ?? null })),
      ...live.tensions.map(t => ({ id: t.id, text: t.text, by: t.by, legacy: true, tasks: t.tasks ?? [], decisions: (live.outcomes[t.id]?.decisions ?? []).map(d => d.text), settled: live.settled[t.id] ?? null })),
    ]
    const given = data['tensions'] ?? []
    if (!Array.isArray(given)) return err(400, 'tensions is a list of {id, outcome, text?}')
    const choices = new Map<string, { outcome: typeof OUTCOMES[number]; text: string | null }>()
    for (const row of given as Record<string, unknown>[]) {
      const t = list.find(x => x.id === row?.['id'])
      if (!t || !(OUTCOMES as readonly unknown[]).includes(row['outcome'])) return err(400, `each tension is {id, outcome: ${OUTCOMES.join('|')}, text?} for a tension of this meeting`)
      const raw = row['text']
      const text = typeof raw === 'string' && raw.trim() ? raw.split(/\s+/).filter(Boolean).join(' ') : null
      if (text && text.length > 500) return err(400, 'decision must be one line of 1-500 characters')
      if (row['outcome'] === 'decision' && !text && !t.decisions.length) return err(400, `say the decision on “${t.text}”`)
      choices.set(t.id, { outcome: row['outcome'] as typeof OUTCOMES[number], text })
    }
    // what was settled live (#297) stands unless the close says otherwise
    for (const t of list) {
      const got = t.settled
      if (choices.has(t.id) || !got) continue
      if (got.outcome === 'decision' && !got.text && !t.decisions.length) continue
      if (got.outcome === 'tasks' && !t.tasks.length) continue
      choices.set(t.id, { outcome: got.outcome, text: got.text ?? null })
    }
    const records: Line[] = []
    const more: string[] = []
    const legacy: Record<string, string> = {}
    const ticks: [string, string][] = []
    const carries: string[] = []
    for (const t of list) {
      const c = choices.get(t.id)
      if (!c) continue
      const words = c.outcome === 'decision' ? `decision: ${c.text ?? t.decisions.join('; ')}`
        : c.outcome === 'tasks' ? (t.tasks.length ? `tasks: ${t.tasks.join(', ')}` : 'tasks') : c.outcome === 'info' ? 'information only' : null
      if (c.outcome === 'decision' && c.text) more.push(c.text)
      if (t.legacy) {
        if (words) legacy[t.id] = words
      } else if (words) {
        records.push({ text: `${t.text}${t.by ? ` — @${t.by}` : ''} → ${words}` })
        ticks.push([t.id, words])
      } else carries.push(t.id)
    }
    const notes = live.notes.map(n => `[${n.at.slice(11, 16)}] ${n.text} — @${n.by}`).filter(x => !f.notes.includes(x))
    const decisions = live.decisions.map(d => d.text).filter(x => !f.decisions.includes(x))
    const extra = more.filter(x => !f.decisions.includes(x) && !decisions.includes(x))
    const actions = live.actions.map(a => ({ text: a.task ? `${a.text} (${a.task})` : a.text, done: !!a.task })).filter(a => !f.actions.some(x => x.text === a.text))
    const tensions = [
      ...live.tensions.map(t => ({ text: `${t.text} — @${t.by}${t.tasks?.length ? ` (${t.tasks.join(', ')})` : ''}${legacy[t.id] ? ` → ${legacy[t.id]}` : ''}` })),
      ...records,
    ].filter(t => !f.tensions.some(x => x.text === t.text))
    const merged: MeetingFile = { ...f, notes: [...f.notes, ...notes], decisions: [...f.decisions, ...decisions, ...extra], actions: [...f.actions, ...actions], tensions: [...f.tensions, ...tensions] }
    const n = this.numbered(merged)
    const created = this.state.created[`${lv.key}|${f.file}`] ?? []
    const items = n.actions.filter(a => !a.done).map(a => {
      const p = parseAction(a.text)
      const level = p.level ?? lv.kind
      const column = p.column ?? defaultColumn(lv.kind, p.owner)
      const key = level === 'hive' ? HIVE : level
      const slug = slugify(p.title)
      const exists = created.includes(`${level}:${slug}`)
      const problem = !this.fx.boards[key] ? `${level} level not set up`
        : lv.kind === 'hive' && (level !== 'hive' || column !== 'inbox') ? 'a hive meeting\'s tasks go to the hive inbox: drop the annotation (the owner moves the task on)' : null
      return {
        line: a.line, text: a.text, title: p.title, level, column, owner: p.owner, due: p.due, slug, path: problem ? '' : `tasks/${column}/${slug}.md`,
        action: problem ? 'error' as const : exists ? 'exists' as const : 'create' as const, message: problem ?? (exists ? 'already created from this meeting' : ''),
      }
    })
    const reported = [...n.updates.map(u => ({ ...u, section: 'updates' })), ...n.tensions.map(t => ({ ...t, section: 'tensions' }))]
      .filter(l => l.ref)
      .map(l => {
        const [level, slug] = l.ref!.split(':') as [string, string]
        const column = this.column(l.ref)
        return { section: l.section, line: l.line, level, slug, text: l.text, column, message: column ? '' : `no task ${slug} at ${level} level (renamed or removed?)` }
      })
    const errors = items.filter(i => i.action === 'error').length
    const result: CloseResult = {
      level: lv.key, file: f.file, merge: { notes: notes.length, decisions: decisions.length, actions: actions.length, tensions: live.tensions.length },
      decisions: merged.decisions, written: false, can_log_decisions: !!this.fx.context.project, push: [], moves: [], logged: 0,
      tensions: list, task_info: this.taskInfo(list.flatMap(t => t.tasks)),
      ...((this.waiting?.(lv.key, f.file) ?? { waiting: [], finalizing: false, recorded: false }) as Pick<CloseResult, 'waiting' | 'finalizing' | 'recorded'>),
      plan: {
        meeting: f.file, meeting_level: lv.kind, items, reported, created: [], linked_tasks: [], warnings: [],
        project: this.fx.context.project?.card ?? null, project_source: items.some(i => i.level !== 'project') ? 'card' : '', errors,
      },
    }
    Object.assign(result.plan, { source: `${lv.kind}:meetings/${f.file}`, write, skipped: [], meeting_updated: false, item_mode: false })
    if (!write || errors) return ok(result)
    const push = new Set<string>()
    for (const item of items.filter(i => i.action === 'create')) {
      const key = item.level === 'hive' ? HIVE : item.level
      const board = this.fx.boards[key]!
      board.cards.push({ slug: item.slug, folder: item.column, column: item.column, title: item.title, owner: item.owner, due: item.due, project: item.level === 'project' ? null : this.fx.context.project?.card ?? null })
      created.push(`${item.level}:${item.slug}`)
      result.plan.created.push(item.path)
      this.host.emit({ type: 'board', level: key, changed: [item.slug], removed: [] })
      if (key.startsWith('hive:')) {
        this.pending(key, [item.path])
        push.add(key)
      }
    }
    this.state.created[`${lv.key}|${f.file}`] = created
    // the tasks made live link to the meeting too
    result.plan.linked_tasks = [...new Set([...created, ...reported.filter(r => r.column).map(r => `${r.level}:${r.slug}`), ...Object.values(live.made).flat()])]
    Object.assign(f, merged, { closed: this.host.today, linked: [...new Set([...f.linked, ...result.plan.linked_tasks])] })
    // each tension's outcome in the one list, or on to the next meeting (of the series)
    const when = (f.date ?? this.host.today).slice(0, 10)
    for (const [id, words] of ticks) {
      const e = this.state.tensions.find(t => t.id === id)
      if (e && !e.done) Object.assign(e, { done: true, draft: false, outcome: `${words} (${when})` })
    }
    const series = this.state.series.some(x => x.level === lv.key && x.slug === f.template) ? f.template : null
    for (const id of carries) {
      const e = this.state.tensions.find(t => t.id === id)
      if (e && !e.done) Object.assign(e, { meeting: null, series: series ?? e.series })
    }
    if (lv.kind === 'hive') {
      this.pending(lv.key, [`meetings/${f.file}`, ...(ticks.length || carries.length ? ['meetings/tensions.md'] : [])])
      push.add(lv.key)
    }
    const wanted = [...(data['done'] as string[] ?? []).map(r => [r, 'done'] as const), ...(data['back'] as string[] ?? []).map(r => [r, 'active'] as const)]
    for (const [ref, to] of wanted) {
      const r = reported.find(x => `${x.level}:${x.slug}` === ref && x.column)
      if (!r) {
        result.moves.push({ ref, moved: false, note: 'not a reported task of this meeting' })
        continue
      }
      const key = r.level === 'hive' ? HIVE : r.level
      const card = this.fx.boards[key]?.cards.find(c => c.slug === r.slug)
      if (!card) continue
      const from = card.column
      card.column = to
      card.folder = to
      const own = card.owner === this.me()
      const sync = key.startsWith('hive:') ? (own && this.consent(key).live ? 'live' : 'pending') : key === 'flowie' ? 'private' : 'local'
      if (sync === 'pending') {
        this.pending(key, [`tasks/${from}/${r.slug}.md`, `tasks/${to}/${r.slug}.md`])
        push.add(key)
      }
      this.host.emit({ type: 'board', level: key, changed: [r.slug], removed: [] })
      result.moves.push({ ref, level: key, to, moved: true, sync, needs_push: sync === 'pending' })
    }
    if (data['decisions'] === true && this.fx.context.project) {
      const fresh = merged.decisions.filter(d => !this.state.logged.includes(d))
      this.state.logged.push(...fresh)
      result.logged = fresh.length
    }
    if (lv.kind === 'hive' && this.state.live[`${lv.key}|${f.file}`] && live.state !== 'ended' && this.me()) {
      this.append(lv.key, f, this.me()!, { v: 1, at: this.nowIso(), kind: 'end' })
    }
    result.written = true
    result.push = [...push]
    Object.assign(result.plan, { meeting_updated: true })
    this.host.emit({ type: 'meeting', level: lv.key, changed: [`meetings/${f.file}`], removed: [] })
    return ok(result)
  }

  // ── recurring series ──
  private occurrence(s: MockSeries, day: string): Occurrence {
    const over = this.state.overrides[`${s.level}|${s.slug}|${day}`] ?? {}
    const time = over.time ?? s.schedule.time
    const file = this.state.files.find(f => f.level === s.level && (f.file === `${day}-${s.slug}.md` || (f.template === s.slug && !!f.date?.startsWith(day))))
    return {
      series: s.slug, name: s.name, date: day, time, start: `${day}T${time}`, duration: s.duration,
      location: over.location ?? s.location, cancelled: !!over.cancelled, reason: over.reason ?? null, moved: 'time' in over,
      room_changed: 'location' in over, file: file?.file ?? null,
    }
  }

  /** Where a write lands, as app_sync.record decides: a hive's waits for a push, the flowie's is private. */
  private wrote(level: string, paths: string[]): { sync: 'local' | 'private' | 'pending' | 'none'; needs_push: boolean } {
    if (!paths.length) return { sync: 'none', needs_push: false }
    this.host.emit({ type: 'meeting', level, changed: paths, removed: [] })
    if (level.startsWith('hive:')) {
      this.pending(level, paths)
      return { sync: 'pending', needs_push: true }
    }
    return { sync: level === 'flowie' ? 'private' : 'local', needs_push: false }
  }

  // ── POST /api/meetings/occurrence ──
  /** POST /api/meetings/new: a one-off meeting with an empty agenda; one of that name already there is opened. */
  newMeeting(data: Record<string, unknown>, screen: boolean): Response {
    if (screen) return err(403, 'not on a shared screen: start a meeting from your own window')
    const lv = this.level(data['level'], screen)
    if ('status' in lv) return lv
    const title = typeof data['title'] === 'string' ? data['title'].trim() : ''
    if (!title || title.length > 120 || /[\x00-\x1f]/.test(title)) return err(400, 'a meeting needs a title of one line')
    const day = typeof data['date'] === 'string' && data['date'] ? data['date'] : this.nowIso().slice(0, 10)
    if (!validDay(day)) return err(400, 'date must be YYYY-MM-DD')
    const name = `${day}-${title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'meeting'}.md`
    if (this.state.files.some(f => f.level === lv.key && f.file === name)) {
      return ok({ level: lv.key, action: 'new', created: false, written: [], file: name, sync: 'none', needs_push: false })
    }
    this.state.files.push({
      level: lv.key, file: name, title, date: `${day}T09:00:00`, duration: 60, location: null, attendees: [], tags: [], closed: null,
      template: null, facts: [], updates: [], tensions: [], actions: [], notes: [], decisions: [], linked: [], blocks: [], cancelled: null,
    })
    const sync = this.wrote(lv.key, [`meetings/${name}`])
    return ok({ level: lv.key, action: 'new', created: true, written: [`meetings/${name}`], file: name, ...sync })
  }

  changeDate(data: Record<string, unknown>, screen: boolean): Response {
    const action = data['action']
    if (action !== 'open' && action !== 'cancel' && action !== 'restore' && action !== 'set') return err(400, 'action is one of open, cancel, restore, set')
    if (screen && action !== 'open') return err(403, 'not on a shared screen: change a date from your own window')
    const lv = this.level(data['level'], screen)
    if ('status' in lv) return lv
    for (const name of ['reason', 'location', 'time']) {
      const v = data[name]
      if (v !== undefined && v !== null && typeof v !== 'string') return err(400, `${name} must be text`)
      if (typeof v === 'string' && (v.trim().length > 200 || /[\x00-\x1f]/.test(v.trim()))) return err(400, `${name} must be one line of at most 200 characters`)
    }
    const slug = data['series']
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return err(400, 'series must be a slug (a-z, 0-9 and -)')
    const day = data['date']
    if (!validDay(day)) return err(400, 'date must be YYYY-MM-DD')
    const s = this.state.series.find(x => x.level === lv.key && x.slug === slug)
    if (!s) return err(404, `no series ${slug} in meetings/config.json`)
    if (datesOf(s.schedule, day, day).length !== 1) {
      const msg = `${day} is not a date of ${slug}`
      return err(409, msg, msg)
    }
    const key = `${lv.key}|${slug}|${day}`
    const over: Override = { ...this.state.overrides[key] }
    const rel = `meetings/series/${slug}/${day}.json`
    const file = this.state.files.find(f => f.level === lv.key && f.file === this.occurrence(s, day).file)
    const written: string[] = []
    if (action === 'open') {
      const occ = this.occurrence(s, day)
      if (occ.cancelled) {
        const msg = `${day} of ${slug} is cancelled${occ.reason ? ` (${occ.reason})` : ''}: restore it first`
        return err(409, msg, msg)
      }
      if (file) return ok({ level: lv.key, action, created: false, written: [], file: file.file, occurrence: occ, sync: 'none', needs_push: false })
      const p = programme(s.agenda_template)
      const made: MeetingFile = {
        level: lv.key, file: `${day}-${slug}.md`, title: s.name, date: `${occ.start}:00`, duration: s.duration, location: occ.location,
        attendees: [], tags: s.default_tags, closed: null, template: slug, facts: [], updates: p.updates, tensions: p.tensions,
        actions: [], notes: [], decisions: [], linked: [], blocks: p.blocks, cancelled: null,
      }
      this.state.files.push(made)
      const sync = this.wrote(lv.key, [`meetings/${made.file}`])
      return ok({ level: lv.key, action, created: true, written: [`meetings/${made.file}`], file: made.file, occurrence: this.occurrence(s, day), ...sync })
    }
    if (action === 'cancel') {
      const reason = typeof data['reason'] === 'string' ? data['reason'].trim() : ''
      over.cancelled = true
      if (reason) over.reason = reason
      else delete over.reason
      if (file) file.cancelled = reason || true
    } else if (action === 'restore') {
      delete over.cancelled
      delete over.reason
      if (file) file.cancelled = null
    } else {
      const location = data['location']
      const time = data['time']
      if (typeof location !== 'string' && typeof time !== 'string') return err(400, 'set needs location or time')
      if (typeof time === 'string' && time.trim() && !TIME_RE.test(time.trim())) return err(400, 'time must be HH:MM (24 h)')
      if (typeof location === 'string') {
        const room = location.trim()
        if (room && room !== (s.location ?? '')) over.location = room
        else delete over.location
        if (file) file.location = room || s.location
      }
      if (typeof time === 'string') {
        const at = time.trim()
        if (at && at !== s.schedule.time) over.time = at
        else delete over.time
        if (file) file.date = `${day}T${at || s.schedule.time}:00`
      }
    }
    if (Object.keys(over).length) this.state.overrides[key] = over
    else delete this.state.overrides[key]
    written.push(rel)
    if (file) written.push(`meetings/${file.file}`)
    const sync = this.wrote(lv.key, written)
    return ok({ level: lv.key, action, written, occurrence: this.occurrence(s, day), ...sync })
  }

  // ── POST /api/meetings/series ──
  define(data: Record<string, unknown>, screen: boolean): Response {
    if (screen) return err(403, 'not on a shared screen: define a series from your own window')
    const lv = this.level(data['level'], screen)
    if ('status' in lv) return lv
    const name = data['name']
    const slug = typeof data['slug'] === 'string' && data['slug'] ? data['slug'] : typeof name === 'string' && name.trim() ? seriesSlug(name) : null
    if (!slug || !SLUG_RE.test(slug)) return err(400, 'slug must be a slug (a-z, 0-9 and -)')
    const old = this.state.series.find(x => x.level === lv.key && x.slug === slug)
    const s: MockSeries = old ? { ...old, schedule: { ...old.schedule } } : {
      level: lv.key, slug, name: slug, duration: 60, location: null, agenda_template: '', default_tags: [],
      schedule: { every: 'week', interval: 1, weekday: 'mon', time: '', starts: this.host.today },
    }
    const line = (v: unknown, field: string): string | Response => {
      if (typeof v !== 'string' || v.trim().length > 200 || /[\x00-\x1f]/.test(v.trim())) return err(400, `${field} must be one line of at most 200 characters`)
      return v.trim()
    }
    if (name !== undefined && name !== null) {
      const n = line(name, 'name')
      if (typeof n !== 'string') return n
      if (!n) return err(400, 'name must not be empty')
      s.name = n
    }
    if (data['location'] !== undefined && data['location'] !== null) {
      const room = line(data['location'], 'location')
      if (typeof room !== 'string') return room
      s.location = room || null
    }
    if (data['duration'] !== undefined && data['duration'] !== null) {
      const minutes = Number(data['duration'])
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 480) return err(400, 'duration must be minutes (1-480)')
      s.duration = minutes
    }
    if (typeof data['agenda_template'] === 'string') s.agenda_template = data['agenda_template'].replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '')
    const weekday = data['weekday']
    if (weekday !== undefined && weekday !== null) {
      if (typeof weekday !== 'string' || !WEEKDAY_KEYS.includes(weekday as Weekday)) return err(400, `schedule.weekday must be one of ${WEEKDAY_KEYS.join(', ')}`)
      s.schedule.weekday = weekday as Weekday
    }
    const time = data['time']
    if (time !== undefined && time !== null) {
      if (typeof time !== 'string' || !TIME_RE.test(time.trim())) return err(400, 'schedule.time must be HH:MM (24 h)')
      s.schedule.time = time.trim()
    }
    const interval = data['interval']
    if (interval !== undefined && interval !== null) {
      if (!Number.isInteger(interval) || (interval as number) < 1 || (interval as number) > 4) return err(400, 'schedule.interval must be 1 (every week) to 4')
      s.schedule.interval = interval as number
    }
    for (const field of ['starts', 'until'] as const) {
      const v = data[field]
      if (v === undefined || v === null) continue
      if (field === 'until' && v === '') { delete s.schedule.until; continue }
      if (!validDay(v)) return err(400, `schedule.${field} must be YYYY-MM-DD`)
      s.schedule[field] = v
    }
    if (!s.schedule.time) return err(400, 'a new series needs --weekday and --time')
    if (s.schedule.until && s.schedule.until < s.schedule.starts) return err(400, 'schedule.until is before schedule.starts')
    if (old) Object.assign(old, s)
    else this.state.series.push(s)
    const sync = this.wrote(lv.key, ['meetings/config.json'])
    const kind = lv.kind
    return ok({
      level: lv.key, action: 'define', created: !old, written: ['meetings/config.json'],
      series: { name: s.name, slug: s.slug, level: kind, duration: s.duration, ...(s.location ? { location: s.location } : {}), agenda_template: s.agenda_template, default_tags: s.default_tags, schedule: s.schedule },
      ...sync,
    })
  }

  /** A test hook: someone else's line in a meeting's Updates or Tensions, as a pull brings it (no event). */
  addLine(level: string, file: string, section: 'updates' | 'tensions', text: string): boolean {
    const f = this.state.files.find(x => x.level === level && x.file === file)
    if (!f || !text.trim()) return false
    f[section] = [...f[section], { text: text.trim() }]
    return true
  }

  // ── GET /api/presence ──
  presence(levelKey: string | null, screen: boolean): Response {
    const hives = this.levels(screen).filter(l => l.kind === 'hive' && (!levelKey || l.key === levelKey))
    if (levelKey && !hives.length) return err(404, `no hive '${levelKey}' here`)
    const optIn = this.fx.settings.user['app_presence'] === 'on'
    const people: Presence['people'] = []
    for (const h of hives) {
      people.push({ level: h.key, handle: 'alex', state: 'online', at: `${this.host.today}T09:59:30Z` })
      if (optIn && this.me()) people.push({ level: h.key, handle: this.me()!, state: 'online', at: `${this.host.today}T10:00:00Z` })
    }
    people.sort((a, b) => a.level.localeCompare(b.level) || a.handle.localeCompare(b.handle))
    return ok({ me: this.me(), opt_in: optIn, hives: hives.map(h => ({ level: h.key, name: h.name, ...this.consent(h.key) })), people })
  }

  /** One route of the area, or null when the path is not one of its. */
  handle(method: string, path: string, q: URLSearchParams, data: Record<string, unknown>, screen: boolean): Response | null {
    switch (`${method} ${path}`) {
      case 'GET /api/meetings/all': return this.all(screen)
      case 'GET /api/meetings/detail': return this.detail(q.get('level'), q.get('file'), screen)
      case 'GET /api/meetings/live': return this.live(q.get('level'), q.get('file'), screen)
      case 'POST /api/meetings/live': return this.postLive(data, screen)
      case 'POST /api/meetings/task': return this.task(data, screen)
      case 'POST /api/meetings/close': return this.close(data, screen)
      case 'POST /api/meetings/tension': return this.tension(data, screen)
      case 'POST /api/meetings/occurrence': return this.changeDate(data, screen)
      case 'POST /api/meetings/new': return this.newMeeting(data, screen)
      case 'POST /api/meetings/series': return this.define(data, screen)
      case 'GET /api/presence': return this.presence(q.get('level'), screen)
      default: return null
    }
  }
}
