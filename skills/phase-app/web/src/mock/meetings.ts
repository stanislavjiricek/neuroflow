// The mock of the meetings area (skills/phase-app/scripts/app_area_meetings.py): the same routes and
// shapes, in memory. Five meetings at three levels around the fixtures' today: a hive lab meeting at
// 10:08 (eight minutes after the end-to-end tests' clock), a project meeting not closed, a closed
// kick-off, the person's own 1:1 and a journal club. Live events, tasks from items and the close
// behave like the server: a hive write outside live sync waits in the repository's pending list,
// nothing is pushed without POST /api/push {confirm: true}.

import type { Card } from '../api/types'
import type { WireRepo } from '../api/wire'
import { parseAction } from '../views/meetings/model'
import type {
  CloseResult, LiveEvent, LiveLine, LiveState, MeetingDetail, MeetingRow, MeetingState, Presence, Stop,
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
}

interface State {
  files: MeetingFile[]
  /** level|file → handle → rows */
  live: Record<string, Record<string, Row[]>>
  team: Record<string, boolean>
  created: Record<string, string[]>
  logged: string[]
}

const states = new WeakMap<Fixtures, State>()
const HIVE = 'hive:example-lab'
const HIVE_REPO = 'example-lab/hive'
const KINDS = ['join', 'leave', 'note', 'action', 'decision', 'tension', 'goto', 'present', 'start', 'end', 'task'] as const
const TEXT_KINDS = ['note', 'action', 'decision', 'tension'] as const
const FILE_RE = /^[A-Za-z0-9][\w.-]{0,150}\.md$/
const STOP_RE = /^[uta]\d{1,5}$/
const EVENT_RE = /^[A-Za-z0-9-]{1,39}:\d{1,6}$/
const REF_RE = /^(project|flowie|hive):[a-z0-9][a-z0-9-]{0,80}$/
const HANDLE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/

function err(status: number, error: string, finding?: string): Response {
  return { status, json: finding ? { error, finding } : { error } }
}

function ok(json: unknown): Response {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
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
        { text: 'Average or mastoid reference for the ERP? — @jana' },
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
    live: { [lab]: { alex: [{ v: 1, at: `${day(0)}T09:58:00Z`, kind: 'join' }, { v: 1, at: `${day(0)}T09:59:00Z`, kind: 'note', text: 'Room 2.14 is ours until 11:00' }] } },
    team: { [HIVE]: true },
    created: {},
    logged: [],
  }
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
    if (!level.startsWith('hive:')) return { person: false, team: false, live: false, presence: false }
    const user = this.fx.settings.user
    const list = Array.isArray(user['app_live']) ? user['app_live'] as string[] : []
    const person = list.includes(HIVE_REPO)
    const team = !!this.state.team[level]
    return { person, team, live: person && team, presence: user['app_presence'] === 'on' }
  }

  // ── GET /api/meetings/all ──
  all(screen: boolean): Response {
    const now = this.now()
    const levels = this.levels(screen)
    const rows: MeetingRow[] = []
    for (const f of this.state.files) {
      const lv = levels.find(l => l.key === f.level)
      if (!lv) continue
      const start = f.date ? new Date(f.date) : null
      const end = start ? new Date(start.getTime() + f.duration * 60000) : null
      const state: MeetingState = f.closed ? 'closed' : !start ? 'undated' : start <= now && now < end! ? 'now' : start > now ? 'upcoming' : 'not-closed'
      rows.push({
        file: f.file, title: f.title, date: f.date, duration: f.duration, location: f.location, tags: f.tags, closed: f.closed,
        template: f.template, attendees: f.attendees, live: !!this.state.live[`${f.level}|${f.file}`], level: f.level,
        level_kind: lv.kind, level_name: lv.name, private: lv.kind === 'flowie', start: f.date ? f.date.slice(0, 16) : null,
        minutes: f.duration, starts_in: start && state === 'upcoming' ? Math.round((start.getTime() - now.getTime()) / 1000) : null, state,
      })
    }
    const upcoming = rows.filter(r => r.state === 'now' || r.state === 'upcoming').sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))
    const next = upcoming[0] ?? null
    if (next && next.state === 'upcoming') next.state = 'next'
    const order: Record<string, number> = { now: 0, next: 1, 'not-closed': 2 }
    const head = rows.filter(r => r.state in order).sort((a, b) => order[a.state]! - order[b.state]! || (a.start ?? '').localeCompare(b.start ?? ''))
    const rest = rows.filter(r => !(r.state in order)).sort((a, b) => (b.start ?? '').localeCompare(a.start ?? ''))
    const pad = (n: number) => String(n).padStart(2, '0')
    return ok({
      now: `${this.host.today}T${pad(now.getHours())}:${pad(now.getMinutes())}:00`,
      levels, meetings: [...head, ...rest],
      next: next ? { level: next.level, file: next.file, title: next.title, start: next.start, minutes: next.minutes, state: next.state } : null,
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
      const level = p.level ?? 'project'
      return {
        id: `a${a.line}`, kind: 'action', line: a.line, done: a.done, text: a.text, title: p.title || a.text, owner: p.owner,
        due: p.due, task_level: level, column: p.column ?? 'inbox', problem: null, private: level === 'flowie' && lv.kind !== 'flowie',
      }
    })
    let agenda = f.facts.length ? [{ heading: 'Project status', lines: f.facts.map(text => ({ text, private: false })) }] : []
    let linked = f.linked
    if (screen) {
      stops = stops.filter(s => !s.private)
      items = items.filter(i => !i.private)
      agenda = agenda.map(b => ({ ...b, lines: b.lines.filter(x => !x.private) }))
      linked = linked.filter(r => !r.startsWith('flowie:'))
    }
    const tensions = lv.key === HIVE ? [{ line: 3, text: `Average or mastoid reference for the ERP? — @jana ${isoDay(this.host.today, -1)}` }] : []
    const detail: MeetingDetail = {
      level: lv.key, level_kind: lv.kind, level_name: lv.name, file: f.file, title: f.title, date: f.date,
      start: f.date ? f.date.slice(0, 16) : null, minutes: f.duration, location: f.location, attendees: f.attendees, tags: f.tags,
      closed: f.closed, template: f.template, live: !!this.state.live[`${f.level}|${f.file}`], private: lv.kind === 'flowie',
      stops: [...stops, ...items.filter(i => !i.done)], agenda, items, notes: f.notes, decisions: f.decisions,
      open_tensions: f.closed ? [] : tensions, linked_tasks: linked, can_live: lv.kind === 'hive', screen,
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
        for (const k of ['text', 'item', 'of', 'ref'] as const) if (typeof row[k] === 'string') e[k] = row[k]
        if (typeof row.on === 'boolean') e.on = row.on
        out.push(e)
      })
    }
    return out.sort((a, b) => a.at.localeCompare(b.at) || a.by.localeCompare(b.by) || Number(a.id.split(':')[1]) - Number(b.id.split(':')[1]))
  }

  /** app_area_meetings.merge_live, step for step. */
  merge(events: LiveEvent[]): Omit<LiveState, 'level' | 'file' | 'meeting' | 'available' | 'me' | 'consent' | 'events'> {
    const here: Record<string, boolean> = {}
    const presenting: Record<string, boolean> = {}
    const positions: Record<string, { item: string; at: string }> = {}
    const tasks: Record<string, string> = {}
    let started: string | null = null
    let ended: string | null = null
    const lists: Record<string, LiveLine[]> = { note: [], action: [], decision: [], tension: [] }
    for (const e of events) {
      if (e.kind === 'join') here[e.by] = true
      else if (e.kind === 'leave') { here[e.by] = false; presenting[e.by] = false }
      else if (e.kind === 'present') presenting[e.by] = e.on !== false
      else if (e.kind === 'goto' && e.item) positions[e.by] = { item: e.item, at: e.at }
      else if (e.kind === 'start') { started = started ?? e.at; ended = null }
      else if (e.kind === 'end') ended = e.at
      else if (e.kind === 'task' && e.of && e.ref) tasks[e.of] = e.ref
      else if (e.kind in lists && e.text) lists[e.kind]!.push({ id: e.id, by: e.by, at: e.at, text: e.text })
    }
    const on = Object.keys(presenting).filter(h => presenting[h])
    const lastPresent = (h: string) => events.filter(e => e.by === h && e.kind === 'present').map(e => e.at).sort().pop() ?? ''
    const presenter = on.length ? on.reduce((a, b) => (lastPresent(b) > lastPresent(a) ? b : a)) : null
    for (const row of lists['action']!) row.task = tasks[row.id] ?? null
    for (const row of lists['tension']!) {
      row.tasks = events.filter(e => e.kind === 'task' && e.of === row.id && typeof e.ref === 'string').map(e => e.ref as string)
      row.task = tasks[row.id] ?? null
    }
    return {
      here: Object.keys(here).filter(h => here[h]).sort(), presenter, position: presenter ? positions[presenter] ?? null : null, positions,
      state: ended ? 'ended' : started ? 'running' : 'idle', started, ended,
      notes: lists['note']!, actions: lists['action']!, decisions: lists['decision']!, tensions: lists['tension']!, tasks,
    }
  }

  live(levelKey: string | null, file: string | null, screen: boolean): Response {
    const lv = this.level(levelKey, screen)
    if ('status' in lv) return lv
    const f = this.meeting(lv.key, file)
    if ('status' in f) return f
    const base = { level: lv.key, file: f.file, me: this.me(), consent: this.consent(lv.key) }
    if (lv.kind !== 'hive') return ok({ ...base, available: false, events: [], ...this.merge([]) })
    const events = this.events(lv.key, f.file)
    return ok({ ...base, meeting: f.file.replace(/\.md$/, ''), available: true, events: events.slice(-500), ...this.merge(events) })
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
    const row: Row = { v: 1, at: this.nowIso(), kind: kind as Row['kind'] }
    if ((TEXT_KINDS as readonly string[]).includes(kind)) {
      const text = data['text']
      if (typeof text !== 'string' || !text.trim() || text.trim().length > 1000 || /[\x00-\x1f]/.test(text.trim())) {
        return err(400, 'text must be one line of 1-1000 characters')
      }
      row.text = text.trim()
    } else if (kind === 'goto') {
      if (typeof data['item'] !== 'string' || !STOP_RE.test(data['item'])) return err(400, 'item must be an agenda stop id (u12, t14, a20)')
      row.item = data['item']
    } else if (kind === 'present') row.on = data['on'] !== false
    const handle = as ?? this.me()
    if (!handle) return err(409, 'no roster handle: set flowie_handle in ~/.neuroflow/user.yaml (/flowie) to take part live')
    return this.append(lv.key, f, handle, row)
  }

  // ── POST /api/meetings/task ──
  task(data: Record<string, unknown>, screen: boolean): Response {
    const mlv = this.level(data['level'], screen)
    if ('status' in mlv) return mlv
    const f = this.meeting(mlv.key, data['file'])
    if ('status' in f) return f
    const tlv = this.level(data['task_level'] ?? mlv.key, screen)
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
    const column = typeof data['column'] === 'string' ? data['column'] : 'inbox'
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
    const notes = live.notes.map(n => `[${n.at.slice(11, 16)}] ${n.text} — @${n.by}`).filter(x => !f.notes.includes(x))
    const decisions = live.decisions.map(d => d.text).filter(x => !f.decisions.includes(x))
    const actions = live.actions.map(a => ({ text: a.task ? `${a.text} (${a.task})` : a.text, done: !!a.task })).filter(a => !f.actions.some(x => x.text === a.text))
    const tensions = live.tensions.map(t => ({ text: `${t.text} — @${t.by}` })).filter(t => !f.tensions.some(x => x.text === t.text))
    const merged: MeetingFile = { ...f, notes: [...f.notes, ...notes], decisions: [...f.decisions, ...decisions], actions: [...f.actions, ...actions], tensions: [...f.tensions, ...tensions] }
    const n = this.numbered(merged)
    const created = this.state.created[`${lv.key}|${f.file}`] ?? []
    const items = n.actions.filter(a => !a.done).map(a => {
      const p = parseAction(a.text)
      const level = p.level ?? 'project'
      const column = p.column ?? 'inbox'
      const key = level === 'hive' ? HIVE : level
      const slug = slugify(p.title)
      const exists = created.includes(`${level}:${slug}`)
      const problem = !this.fx.boards[key] ? `${level} level not set up` : null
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
      level: lv.key, file: f.file, merge: { notes: notes.length, decisions: decisions.length, actions: actions.length, tensions: tensions.length },
      decisions: merged.decisions, written: false, can_log_decisions: !!this.fx.context.project, push: [], moves: [], logged: 0,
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
    result.plan.linked_tasks = [...created, ...reported.filter(r => r.column).map(r => `${r.level}:${r.slug}`)]
    Object.assign(f, merged, { closed: this.host.today, linked: [...new Set([...f.linked, ...result.plan.linked_tasks])] })
    if (lv.kind === 'hive') {
      this.pending(lv.key, [`meetings/${f.file}`])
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
      case 'GET /api/presence': return this.presence(q.get('level'), screen)
      default: return null
    }
  }
}
