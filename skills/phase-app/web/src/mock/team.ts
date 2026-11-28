// The Team area's routes in the mock API, answering as skills/phase-app/scripts/app_area_team.py does: the
// lounge (a hive's chat, one append-only file per person: a write is `pending` until a confirmed push, as the
// fixtures' person has no live-sync consent), the git-log feed, the pulse, the weekly review, health updates and
// named milestones, saved views and the invite text. State lives beside the MockApi and resets with it.

import type {
  ChatMessage, Feed, FeedEntry, HealthUpdate, Milestone, Pulse, Review, SavedView,
} from '../views/team/types'
import { mentionsIn } from '../views/team/team-model'
import { isoAt, isoDay } from './fixtures'
import type { MockApi, MockResponse } from './server'

interface TeamState {
  rooms: Record<string, ChatMessage[]>
  health: Record<string, { updates: HealthUpdate[]; milestones: Milestone[] }>
  views: SavedView[]
  feed: FeedEntry[]
  counter: number
  minutes: number
}

const states = new WeakMap<MockApi, TeamState>()
const HIVE = 'hive:example-lab'
const ROOM_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const STATUSES = ['on-track', 'at-risk', 'blocked', 'done']
const VIEW_PATH_RE = /^\/[a-z0-9/_-]{0,80}(?:\?[A-Za-z0-9=&:%._~+-]{0,200})?$/

function err(status: number, error: string, finding?: string): MockResponse {
  return { status, json: finding ? { error, finding } : { error } }
}

function ok(json: unknown): MockResponse {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

function seed(today: string): TeamState {
  const at = (n: number, hhmm: string) => isoAt(today, n, hhmm)
  const month = today.slice(0, 7)
  const msg = (id: number, n: number, hhmm: string, by: string, text: string): ChatMessage => ({
    id: `m-${String(id).padStart(12, '0')}`, at: at(n, hhmm), by, text, mentions: mentionsIn(text, by), month,
  })
  const source = (name: string, level: string | null, kind: 'hive' | 'project' = 'project') => ({ name, level, kind })
  const lab = source('Example Lab', HIVE, 'hive')
  const odd = source('oddball-eeg', 'project')
  const mem = source('memory-fmri', null)
  const entry = (sha: string, n: number, hhmm: string, author: string, subject: string, kind: FeedEntry['kind'], src: FeedEntry['source']): FeedEntry =>
    ({ sha, at: at(n, hhmm), author, subject, kind, source: src })
  return {
    rooms: {
      general: [
        msg(1, -1, '16:40', 'alex', 'The second EEG room is free on Thursdays from January.'),
        msg(2, -1, '16:52', 'jana', 'Good. I will move the pilot sessions there.'),
        msg(3, 0, '08:05', 'alex', 'Morning. @jana the new caps arrived, two medium ones.'),
        msg(4, 0, '08:31', 'jana', 'Thanks! I will check the impedances before lunch.'),
      ],
      analysis: [
        msg(5, -2, '11:20', 'alex', 'ICA labels for sub-01 to sub-06 are in the shared sheet.'),
      ],
    },
    health: {
      'oddball-eeg': {
        updates: [
          { at: at(-1, '17:00'), by: 'jana', status: 'on-track', text: 'Preprocessing for 24 of 24 participants; ICA labelling half done.' },
          { at: at(-8, '17:00'), by: 'jana', status: 'at-risk', text: 'Two caps broken; recording slipped a week.' },
        ],
        milestones: [
          { id: 'ms-0a1b2c3d', name: 'Data collection complete', at: at(-2, '12:00'), by: 'alex', due: isoDay(today, -3), state: 'reached', type: 'milestone', reached_at: at(-2, '12:00') },
          { id: 'ms-0a1b2c3e', name: 'Abstract submitted', at: at(-20, '09:00'), by: 'jana', due: isoDay(today, 7), state: 'planned', type: 'paper', reached_at: null },
        ],
      },
      'memory-fmri': {
        updates: [{ at: at(-3, '10:00'), by: 'alex', status: 'blocked', text: 'Waiting for the scanner upgrade; no sessions until it is back.' }],
        milestones: [],
      },
    },
    views: [
      { level: 'flowie', slug: 'my-overdue', name: 'My overdue', path: '/board?level=flowie', by: 'jana', at: at(-5, '09:00') },
      { level: HIVE, slug: 'lab-board', name: 'Lab board', path: '/board?level=hive:example-lab', by: 'alex', at: at(-12, '09:00') },
    ],
    feed: [
      entry('5e1c0d7a21', 0, '09:12', 'Jana Example', 'tasks: move qc-report → active', 'task', odd),
      entry('9a3f1b2c44', 0, '08:40', 'Alex Example', 'Order two medium caps', 'commit', lab),
      entry('c0ffee1234', -1, '17:02', 'Jana Example', 'app: health oddball-eeg (on-track)', 'health', lab),
      entry('ab12cd34ef', -1, '15:12', 'Jana Example', 'Filter at 0.1 Hz before ICA', 'commit', odd),
      entry('77aa88bb99', -2, '12:01', 'Alex Example', 'app: milestone oddball-eeg: Data collection complete (reached)', 'milestone', lab),
      entry('1234abcd56', -3, '10:30', 'Jana Example', 'Draft the results section', 'commit', mem),
      entry('fe98dc7654', -6, '14:00', 'Alex Example', 'tasks: move room-booking → done', 'task', lab),
    ],
    counter: 100,
    minutes: 1,
  }
}

function state(api: MockApi): TeamState {
  let s = states.get(api)
  if (!s) {
    s = seed(api.today)
    states.set(api, s)
  }
  return s
}

export function resetTeam(api: MockApi): void {
  states.set(api, seed(api.today))
}

function hiveOf(api: MockApi, level: unknown): string | MockResponse {
  if (level === undefined || level === null || level === '') return api.fixtures.context.hives[0]?.key ?? err(404, 'no hive here: join one with /neuroflow:hive --init')
  if (typeof level !== 'string') return err(400, 'level must be hive:{key}')
  if (!level.startsWith('hive:')) return err(400, "this is a hive's: level must be hive:{key}")
  if (!api.fixtures.context.hives.some(h => h.key === level)) return err(404, `no level '${level}' here`)
  return level
}

/** The hive a read's optional `?level=` names (a Team view's hive tab); null for the whole context. */
function scopeOf(api: MockApi, q: URLSearchParams): string | null | MockResponse {
  const level = q.get('level')
  return level ? hiveOf(api, level) : null
}

/** Whether a source, a task or a project of the fixtures is in the scope: every one of them belongs to Example Lab,
 * so another hive (one a test adds) has nothing yet but itself. */
const inScope = (scope: string | null) => scope === null || scope === HIVE

/** A hive write without the live-sync consent: the file joins the repository's pending list. */
function pending(api: MockApi, level: string, file: string): { sync: 'pending' | 'private'; needs_push: boolean; committed: null } {
  if (level === 'flowie') return { sync: 'private', needs_push: false, committed: null }
  const repo = api.fixtures.sync.find(r => r.level === level)
  if (repo) {
    repo.pending = [...new Set([...repo.pending, file])].sort()
    api.emit({ type: 'sync', ...repo })
  }
  return { sync: 'pending', needs_push: true, committed: null }
}

function cleanText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().replace(/\n{4,}/g, '\n\n\n')
  return text && text.length <= limit ? text : null
}

/** The mock's clock: the fixtures' today from 10:00, a minute later at each write, so order is stable. */
function now(api: MockApi): string {
  const s = state(api)
  const minute = Math.min(59, s.minutes++)
  return `${api.today}T10:${String(minute).padStart(2, '0')}:00Z`
}

function people(api: MockApi, s: TeamState): string[] {
  const set = new Set<string>([api.fixtures.context.handle ?? 'jana'])
  for (const list of Object.values(s.rooms)) for (const m of list) set.add(m.by)
  for (const c of api.fixtures.boards[HIVE]?.cards ?? []) if (c.owner) set.add(c.owner)
  return [...set].sort()
}

/** The Team routes; null when the route is not the Team area's. */
export function teamRoute(api: MockApi, method: string, path: string, q: URLSearchParams, data: Record<string, unknown>, screen: boolean): MockResponse | null {
  const s = state(api)
  const handle = api.fixtures.context.handle ?? 'jana'
  const room = /^\/api\/lounge\/([^/]+)$/.exec(path)?.[1]
  if (room !== undefined) {
    if (!ROOM_RE.test(room)) return err(404, `no route ${path}`)
    if (method === 'GET') {
      const level = hiveOf(api, q.get('level'))
      if (typeof level !== 'string') return level
      const months = Number(q.get('months') ?? 2)
      if (!Number.isInteger(months) || months < 1 || months > 24) return err(400, 'months must be between 1 and 24')
      return ok({ level, room, messages: s.rooms[room] ?? [], older: false, handle })
    }
    if (method === 'POST') {
      if (screen) return err(403, 'not on a shared screen')
      const level = hiveOf(api, data['level'])
      if (typeof level !== 'string') return level
      const text = cleanText(data['text'], 4000)
      if (!text) return err(400, 'text must be 1-4000 characters')
      const reply = data['reply_to']
      if (reply !== undefined && (typeof reply !== 'string' || !/^m-[0-9a-f]{12}$/.test(reply))) return err(400, 'reply_to must be a message id')
      const at = now(api)
      const id = `m-${(++s.counter).toString(16).padStart(12, '0')}`
      const mentions = mentionsIn(text, handle)
      const message: ChatMessage = { id, at, by: handle, text, mentions, month: at.slice(0, 7), ...(reply ? { reply_to: reply } : {}) }
      ;(s.rooms[room] ??= []).push(message)
      const file = `app/lounge/${room}/${at.slice(0, 7)}/${handle}.jsonl`
      const sync = pending(api, level, file)
      api.emit({ type: 'chat', level, room, by: handle, lines: [{ id, at, text, ...(mentions.length ? { mentions } : {}) }], reset: false })
      return ok({ level, room, message, ...sync })
    }
    return null
  }
  const route = `${method} ${path}`
  switch (route) {
    case 'GET /api/lounge': {
      const level = hiveOf(api, q.get('level'))
      if (typeof level !== 'string') return level
      const names = Object.keys(s.rooms)
      if (!names.includes('general')) names.unshift('general')
      const last = (r: string) => s.rooms[r]?.at(-1)?.at ?? null
      const rooms = names.map(r => ({ room: r, last: last(r), months: s.rooms[r]?.length ? 1 : 0 }))
        .sort((a, b) => Number(a.room !== 'general') - Number(b.room !== 'general') || (b.last ?? '').localeCompare(a.last ?? '') || a.room.localeCompare(b.room))
      const name = api.fixtures.context.hives.find(h => h.key === level)?.name ?? level
      return ok({ level, name, rooms, people: people(api, s), handle })
    }
    case 'GET /api/team/feed': {
      const days = Number(q.get('days') ?? 14)
      if (!Number.isInteger(days) || days < 1 || days > 90) return err(400, 'days must be between 1 and 90')
      const scope = scopeOf(api, q)
      if (scope !== null && typeof scope !== 'string') return scope
      const feed: Feed = inScope(scope)
        ? {
            days, level: scope, entries: s.feed.filter(e => !screen || e.source.level !== null),
            sources: [{ name: 'oddball-eeg', level: 'project', kind: 'project' }, { name: 'Example Lab', level: HIVE, kind: 'hive' },
              ...(screen ? [] : [{ name: 'memory-fmri', level: null, kind: 'project' as const }])],
          }
        : { days, level: scope, entries: [], sources: [{ name: api.fixtures.context.hives.find(h => h.key === scope)?.name ?? scope!, level: scope, kind: 'hive' }] }
      return ok(feed)
    }
    case 'GET /api/team/pulse': {
      const days = Number(q.get('days') ?? 28)
      if (!Number.isInteger(days) || days < 7 || days > 84) return err(400, 'days must be between 7 and 84')
      const scope = scopeOf(api, q)
      if (scope !== null && typeof scope !== 'string') return scope
      const counts = Array.from({ length: days }, (_, i) => {
        const back = days - 1 - i
        const weekday = new Date(`${isoDay(api.today, -back)}T12:00:00Z`).getUTCDay()
        if (!inScope(scope)) return 0
        return weekday === 0 || weekday === 6 ? (back % 5 === 0 ? 1 : 0) : 3 + ((back * 7) % 9)
      })
      const top = Math.max(...counts, 1)
      const pulse: Pulse = {
        from: isoDay(api.today, -(days - 1)), to: api.today, level: scope, total: counts.reduce((a, b) => a + b, 0),
        days: counts.map((count, i) => ({ date: isoDay(api.today, -(days - 1 - i)), count, level: (count === 0 ? 0 : Math.min(4, 1 + Math.floor((3 * count) / top))) as Pulse['days'][number]['level'] })),
      }
      return ok(pulse)
    }
    case 'GET /api/team/review': {
      const scope = scopeOf(api, q)
      if (scope !== null && typeof scope !== 'string') return scope
      if (!inScope(scope)) {
        const empty: Review = { from: isoDay(api.today, -6), to: api.today, level: scope, done: [], milestones: [], health: [], meetings: [], next: [], due: [], activity: { commits: 0, active_days: 0 } }
        return ok(empty)
      }
      const reached = Object.entries(s.health).flatMap(([project, h]) => h.milestones
        .filter(m => m.state === 'reached' && (m.reached_at ?? '') >= isoDay(api.today, -6))
        .map(m => ({ ...m, project, source: 'Example Lab' })))
      const review: Review = {
        from: isoDay(api.today, -6), to: api.today, level: scope,
        done: [
          { title: 'Book the EEG room for January', slug: 'room-booking', level: HIVE, source: 'Example Lab' },
          { title: 'Validate BIDS for all 24 participants', slug: 'bids-validate', level: 'project', source: 'oddball-eeg' },
          { title: 'Photodiode latency check', slug: 'photodiode', level: 'project', source: 'oddball-eeg' },
        ],
        milestones: reached,
        health: Object.entries(s.health).flatMap(([project, h]) => h.updates.filter(u => u.at >= isoDay(api.today, -6)).map(u => ({ ...u, project, source: 'Example Lab' }))),
        meetings: [{ title: 'Lab meeting', date: `${isoDay(api.today, -2)}T10:00`, level: HIVE, source: 'Example Lab' }],
        next: [
          { what: 'QC report to Alex', date: isoDay(api.today, 2), kind: 'deadline', source: 'oddball-eeg' },
          { what: 'Abstract: Example Neuroscience Meeting', date: isoDay(api.today, 7), kind: 'deadline', source: 'oddball-eeg' },
          { what: 'oddball-eeg: Abstract submitted', date: isoDay(api.today, 7), kind: 'milestone', source: 'Example Lab' },
        ],
        due: [{ title: 'Order two medium caps', slug: 'cap-sizes', level: HIVE, source: 'Example Lab', due: isoDay(api.today, 4) }],
        activity: { commits: 31, active_days: 5 },
      }
      return ok(review)
    }
    case 'GET /api/team/health': {
      const level = hiveOf(api, q.get('level'))
      if (typeof level !== 'string') return level
      const projects = Object.entries(s.health).filter(() => inScope(level)).map(([project, h]) => {
        const updates = [...h.updates].sort((a, b) => b.at.localeCompare(a.at))
        const milestones = [...h.milestones].sort((a, b) => Number(a.state === 'reached') - Number(b.state === 'reached') || (a.due ?? '9999').localeCompare(b.due ?? '9999'))
        return { project, latest: updates[0] ?? null, updates: updates.slice(0, 20), milestones }
      }).sort((a, b) => (b.latest?.at ?? '').localeCompare(a.latest?.at ?? ''))
      return ok({ level, name: api.fixtures.context.hives.find(h => h.key === level)?.name ?? level, projects })
    }
    case 'POST /api/team/health': {
      if (screen) return err(403, 'not on a shared screen')
      const level = hiveOf(api, data['level'])
      if (typeof level !== 'string') return level
      const project = data['project']
      if (typeof project !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(project) || project.includes('..')) return err(400, "project must be a project's card id")
      const status = data['status']
      if (typeof status !== 'string' || !STATUSES.includes(status)) return err(400, `status is one of ${STATUSES.join(', ')}`)
      const text = cleanText(data['text'], 2000)
      if (!text) return err(400, 'text must be 1-2000 characters')
      const update: HealthUpdate = { at: now(api), by: handle, status: status as HealthUpdate['status'], text }
      ;(s.health[project] ??= { updates: [], milestones: [] }).updates.push(update)
      return ok({ level, project, update, ...pending(api, level, `app/health/${project}.jsonl`) })
    }
    case 'POST /api/team/milestone': {
      if (screen) return err(403, 'not on a shared screen')
      const level = hiveOf(api, data['level'])
      if (typeof level !== 'string') return level
      const project = data['project']
      if (typeof project !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/.test(project) || project.includes('..')) return err(400, "project must be a project's card id")
      const name = cleanText(data['name'], 200)
      if (!name || name.includes('\n')) return err(400, 'name must be 1-200 characters')
      const st = data['state'] ?? 'planned'
      const type = data['type'] ?? 'milestone'
      if (st !== 'planned' && st !== 'reached') return err(400, 'state is one of planned, reached')
      if (type !== 'milestone' && type !== 'paper') return err(400, 'type is one of milestone, paper')
      const due = data['due']
      if (due !== undefined && due !== null && (typeof due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(due))) return err(400, 'due must be a date (YYYY-MM-DD)')
      const id = typeof data['id'] === 'string' ? data['id'] : `ms-${(++s.counter).toString(16).padStart(8, '0')}`
      if (!/^ms-[0-9a-f]{8,12}$/.test(id)) return err(400, 'id must be a milestone id')
      const at = now(api)
      const milestone: Milestone = { id, name, at, by: handle, due: (due as string | undefined) ?? null, state: st, type, reached_at: st === 'reached' ? at : null }
      const h = (s.health[project] ??= { updates: [], milestones: [] })
      h.milestones = [...h.milestones.filter(m => m.id !== id), milestone]
      return ok({ level, project, milestone, celebrate: st === 'reached', ...pending(api, level, `app/health/${project}.jsonl`) })
    }
    case 'GET /api/team/invite': {
      const level = hiveOf(api, q.get('level'))
      if (typeof level !== 'string') return level
      const hive = api.fixtures.context.hives.find(h => h.key === level)!
      const text = `Join ${hive.name} in neuroflow.\n\n1. Ask someone who runs ${hive.repo} to give you access to the repository.\n`
        + `2. Install the neuroflow plugin in Claude Code.\n3. Run /neuroflow:hive --init and connect to ${hive.repo}.\n\n`
        + 'Then /neuroflow:app shows the team’s board, lounge and meetings.'
      return ok({ level, name: hive.name, repo: hive.repo, text })
    }
    case 'GET /api/views': {
      const scope = scopeOf(api, q)
      if (scope !== null && typeof scope !== 'string') return scope
      return ok({ views: s.views.filter(v => !(screen && v.level === 'flowie') && (scope === null || v.level === 'flowie' || v.level === scope)) })
    }
    case 'POST /api/views': {
      if (screen) return err(403, 'not on a shared screen')
      const level = data['level']
      if (level !== 'flowie' && (typeof level !== 'string' || !api.fixtures.context.hives.some(h => h.key === level))) return err(400, 'a view is saved to the flowie or a hive')
      const name = cleanText(data['name'], 80)
      if (!name || name.includes('\n')) return err(400, 'name must be 1-80 characters')
      const path = data['path']
      if (typeof path !== 'string' || !VIEW_PATH_RE.test(path) || path.includes('//') || path.includes('..')) return err(400, 'path must be a path inside the app')
      const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'view'
      let slug = base
      for (let i = 2; s.views.some(v => v.level === level && v.slug === slug); i++) slug = `${base}-${i}`
      const view: SavedView = { level, slug, name, path, by: handle, at: now(api) }
      s.views.push(view)
      return ok({ view, ...pending(api, level, `app/views/${slug}.json`) })
    }
    case 'POST /api/views/delete': {
      if (screen) return err(403, 'not on a shared screen')
      const { level, slug } = data as { level: string; slug: string }
      if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return err(400, "slug must be a view's slug")
      const found = s.views.find(v => v.level === level && v.slug === slug)
      if (!found) return err(404, `no view ${slug} at ${String(level)}`)
      s.views = s.views.filter(v => v !== found)
      return ok({ removed: slug, level, ...pending(api, level, `app/views/${slug}.json`) })
    }
    default:
      return null
  }
}
