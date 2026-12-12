// The mock API: the app server's routes and shapes (skills/phase-app/scripts/app_server.py, see
// api/wire.ts) in memory, for development, unit tests and the end-to-end tests. It runs in Node (the
// Vite dev and preview servers mount it, see vite-plugin.ts) and has no browser code.
//
// Writes behave like the server: a project write is `local`, a flowie write `private`, a hive write
// `pending` (needs_push) until POST /api/push {level, confirm: true, files} names exactly the
// repository's pending files. GET /api/inbox (flowie app/inbox.jsonl, {items}) and GET /api/task
// ({level, card, notes, history}) answer as app_data.inbox and app_data.task do.

import type { ApiError, Card, CommandInfo } from '../api/types'
import type { WriteSync } from '../api/wire'
import { AiMock } from './ai'
import { AudioMock } from './audio'
import { CONTEXT_ID, makeFixtures, type Fixtures } from './fixtures'
import { labRoute } from './lab'
import { GliasMock } from './glias'
import { MachinesMock } from './machines'

import { KnowledgeMock } from './knowledge'

import { MeetingsMock } from './meetings'

import { resetTeam, teamRoute } from './team'

export interface MockResponse {
  status: number
  json: unknown
}

export type Listener = (event: Record<string, unknown>) => void

export interface MockOptions {
  today?: string
  commands?: CommandInfo[]
  /** the AI area: how long a mock agent run takes (0: it finishes at once) */
  agentDelayMs?: number
}

const MAX_BODY = 1024 * 1024
/** user.yaml keys the server accepts (app_data.USER_KEYS). The app writes auto_migrate and update_check (Settings →
 *  Updates), app_hives (the hive switch) and app_presence (the presence opt-in); every other key it only shows. */
export const USER_KEYS = ['default_mode', 'task_finish', 'wiki_auto', 'app_presence', 'app_live', 'app_live_all', 'app_hives',
  'auto_migrate', 'update_check']
/** the allowed values of the keys that are one of a few words (app_data.USER_KEYS): anything else is a 400 */
const USER_CHOICES: Record<string, string[]> = {
  default_mode: ['teacher', 'executor', 'critic'], task_finish: ['learn', 'meeting', 'done', 'ask'], wiki_auto: ['ask', 'off'],
  app_presence: ['on', 'off'], app_hives: ['project', 'all'], auto_migrate: ['on', 'off'], update_check: ['on', 'off'],
}
const EDITABLE = ['title', 'owner', 'due', 'tags', 'phase', 'meeting_item', 'meeting_note', 'blocked_by']

function err(status: number, error: string, finding?: string): MockResponse {
  const body: ApiError = finding ? { error, finding } : { error }
  return { status, json: body }
}

/** A copy, as the server serializes: an answer never shares objects with the mock's state. */
function ok(json: unknown): MockResponse {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

function slugify(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'task'
}

/** A safe relative path inside a level: no `..`, no absolute path, no drive letter. */
export function safePath(path: string): boolean {
  if (!path || path.length > 300) return false
  if (/^[\\/]|^[a-zA-Z]:|\0/.test(path)) return false
  return !path.split(/[\\/]/).some(part => part === '..')
}

export class MockApi {
  private fx!: Fixtures
  private listeners = new Set<Listener>()
  private counter = 0
  private eventId = 0
  /** the X-NF-Context of the last API call, for the tests */
  lastContext: string | null = null
  readonly visibility = new Map<string, boolean>()
  readonly today: string
  private readonly commands: CommandInfo[] | undefined
  /** the knowledge area (A7): its routes, and the wiki and search reads it answers for the core */
  private knowledge!: KnowledgeMock

  /** the meetings area (app_area_meetings.py) */
  readonly meetings = new MeetingsMock(this)
  private readonly agentDelayMs: number | undefined
  /** the AI area's routes (mock/ai.ts) */
  ai!: AiMock
  /** the other machines over ssh (mock/machines.ts) */
  machines!: MachinesMock
  /** the person's glias (mock/glias.ts) */
  glias!: GliasMock
  /** neuroflow live's audio area (mock/audio.ts) */
  audio!: AudioMock

  constructor(options: MockOptions = {}) {
    this.today = options.today ?? new Date().toISOString().slice(0, 10)
    this.commands = options.commands
    this.agentDelayMs = options.agentDelayMs
    this.reset()
  }

  reset(): void {
    this.fx = makeFixtures(this.today, this.commands)
    this.knowledge = new KnowledgeMock(() => this.fx, this.today)
    this.machines = new MachinesMock(event => this.emit(event), this.today)
    this.ai = new AiMock(() => this.fx, event => this.emit(event), this.today, this.agentDelayMs)
    this.ai.machines = this.machines
    this.glias = new GliasMock(event => this.emit(event), this.today)
    this.ai.glias = this.glias
    this.audio = new AudioMock(event => this.emit(event))
    this.audio.liveAppend = body => this.meetings.postLive(body, false)
    this.meetings.waiting = (level, file) => this.audio.waitingFor(level, file)
    this.counter = 0
    this.lastContext = null
    resetTeam(this)
  }

  get fixtures(): Fixtures {
    return this.fx
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Sends one event to every stream, with the server's `id` and `at`. */
  emit(event: Record<string, unknown>): void {
    const full = { ...event, id: ++this.eventId, at: new Date().toISOString() }
    for (const listener of this.listeners) listener(full)
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  newClient(): string {
    return `c-${(++this.counter).toString(16).padStart(12, '0')}`
  }

  /** One request. `url` is a path with its query; `body` the raw request body, if any. */
  handle(method: string, url: string, body?: string, headers: Record<string, string | undefined> = {}): MockResponse {
    const parsed = new URL(url, 'http://127.0.0.1')
    const path = parsed.pathname
    const q = parsed.searchParams
    this.lastContext = headers['x-nf-context'] ?? q.get('ctx') ?? this.lastContext
    let data: Record<string, unknown> = {}
    if (method === 'POST') {
      if ((body ?? '').length > MAX_BODY) return err(413, 'the request body is too large')
      try {
        data = body ? JSON.parse(body) as Record<string, unknown> : {}
      } catch {
        return err(400, 'the request body is not JSON')
      }
      if (typeof data !== 'object' || data === null || Array.isArray(data)) return err(400, 'the request body must be a JSON object')
    }
    const screen = q.get('screen') === '1' || q.get('screen') === 'true'
    const route = `${method} ${path}`
    const area = labRoute(this.fx, this.today, e => this.emit(e), method, path, q, data, screen)
    if (area) return area

    const knowledge = this.knowledge.handle(method, path, q, data, screen)
    if (knowledge) return knowledge
    const machines = this.machines.handle(method, path, data, screen)
    if (machines) return machines
    const glias = this.glias.handle(method, path, data, screen)
    if (glias) return glias
    const audio = this.audio.handle(method, path, q, data, screen)
    if (audio) return audio
    switch (route) {
      case 'GET /api/health':
        return ok({ ok: true, pid: 4242, port: 47820, version: this.fx.context.version, clients: this.listenerCount })
      case 'GET /api/context': {
        // app_hives: all shows every joined hive inside the project too; never on a shared screen
        // (saveSettings keeps fx.context.hives to what this window shows, so every mock route agrees)
        const all = !screen && this.fx.settings.user['app_hives'] === 'all'
        const hives = screen ? this.fx.context.hives.filter(h => h.linked !== false) : this.fx.context.hives
        const scope = this.fx.context.hive_scope
          ? { ...this.fx.context.hive_scope, mode: all ? 'all' as const : 'project' as const, hidden: screen || all ? 0 : this.fx.otherHives.length, joined: screen ? 0 : this.fx.context.hive_scope.joined }
          : null
        return ok({ ...this.fx.context, hives, hive_scope: scope, screen, context: screen ? `${CONTEXT_ID}-s` : CONTEXT_ID })
      }
      case 'GET /api/home':
        return ok(this.fx.home)
      case 'GET /api/project':
        return ok(screen ? { ...this.fx.project, sessions: [] } : this.fx.project)
      case 'GET /api/reasoning': {
        const phase = q.get('phase') ?? ''
        if (!/^[a-z-]{1,40}$/.test(phase)) return err(400, 'unknown phase')
        return ok({ phase, entries: this.fx.reasoning[phase] ?? [] })
      }
      case 'GET /api/board': {
        const level = q.get('level') ?? 'project'
        if (screen && level === 'flowie') return err(403, 'the flowie is private on a shared screen')
        const board = this.fx.boards[level]
        return board ? ok(board) : err(404, `no level ${level}`)
      }
      case 'GET /api/task': {
        const level = q.get('level') ?? 'project'
        const slug = q.get('slug') ?? ''
        if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) return err(400, 'slug must be a task slug (a-z, 0-9, -)')
        if (screen && level === 'flowie') return err(403, 'the flowie is private: not on a shared screen')
        if (!this.fx.boards[level]) return err(404, `no level ${level}`)
        const found = this.fx.boards[level]!.cards.find(c => c.slug === slug)
        if (!found) return err(404, `no task ${slug} on the ${level} board`)
        return ok({
          level,
          card: found,
          notes: this.fx.notes[slug] ?? '',
          history: [{ sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', at: `${this.today}T09:00:00+00:00`, subject: `tasks: move ${found.slug} → ${found.column}`, author: found.owner ?? 'jana' }],
        })
      }
      case 'POST /api/tasks/move':
        return this.move(data)
      case 'POST /api/tasks/take':
        return this.take(data)
      case 'POST /api/tasks/add':
        return this.add(data)
      case 'POST /api/tasks/edit':
        return this.edit(data)
      case 'POST /api/push':
        return this.push(data)
      case 'GET /api/meetings':
        return ok({ level: q.get('level') ?? 'project', meetings: [] })
      case 'GET /api/meeting':
      case 'GET /api/wiki/page': {
        const p = q.get('file') ?? q.get('path') ?? ''
        if (!safePath(p)) return err(400, 'the path leaves the level')
        return err(404, 'not found')
      }
      case 'GET /api/wiki':
        return ok({ level: q.get('level') ?? 'project', pages: [] })
      case 'GET /api/search':
        return ok({ query: q.get('q') ?? '', scope: q.get('scope') ?? 'all', hits: [], ms: 3 })
      case 'GET /api/glia':
        return ok(this.fx.glia)
      case 'GET /api/commands':
        return ok({ commands: this.fx.commands })
      case 'GET /api/news':
        return ok(this.fx.news)
      case 'GET /api/settings':
        return screen ? err(403, 'settings are private on a shared screen') : ok(this.fx.settings)
      case 'POST /api/settings':
        return screen ? err(403, 'settings are private: not on a shared screen') : this.saveSettings(data)
      case 'GET /api/sync':
        return ok({ repos: this.fx.sync.filter(r => !(screen && r.level === 'flowie')), offline: this.fx.sync.some(r => r.paused) })
      case 'POST /api/sync/offline': {
        if (typeof data['on'] !== 'boolean') return err(400, 'on must be true or false')
        for (const repo of this.fx.sync) {
          repo.paused = data['on']
          this.emit({ type: 'sync', ...repo })
        }
        return ok({ offline: data['on'] })
      }
      case 'POST /api/sync/all':
        return this.syncAll(data, screen)
      case 'GET /api/inbox':
        return screen ? err(403, 'the inbox is private on a shared screen') : ok({ items: this.fx.inbox })
      case 'POST /api/bridge': {
        const command = data['command']
        if (screen) return err(403, 'not on a shared screen')
        if (typeof command !== 'string' || !command.startsWith('/')) return err(400, 'a command starts with /')
        return ok({ id: `r-${++this.counter}`, queued: true })
      }
      case 'POST /api/visibility': {
        const client = String(data['client'] ?? '')
        const known = this.visibility.has(client)
        if (known) this.visibility.set(client, !!data['visible'])
        return ok({ ok: known })
      }
      case 'POST /api/sync/retry': {
        const level = data['level']
        if (typeof level !== 'string') return err(400, 'name the level')
        const repo = this.fx.sync.find(r => r.level === level)
        if (!repo) return err(404, `no level ${level}`)
        Object.assign(repo, { state: 'synced', behind: 0, error: null, last: new Date().toISOString() })
        this.emit({ type: 'sync', ...repo })
        return ok({ ok: true })
      }
      case 'POST /api/stop':
        return ok({ ok: true, stopping: true })
      case 'POST /api/claude/ask':
        return this.ai.ask(data, screen)
      default:
        return this.meetings.handle(method, path, q, data, screen)
          ?? teamRoute(this, method, path, q, data, screen)
          ?? this.ai.handle(method, path, q, data, screen) ?? err(404, `no route ${path}`)
    }
  }

  private syncOf(level: string): WriteSync {
    if (level === 'flowie') return 'private'
    if (level.startsWith('hive:')) return 'pending'
    return 'local'
  }

  /** Commits a hive write: its files join the repository's pending list. */
  private commit(level: string, files: string[]): { sync: WriteSync; needs_push: boolean; committed: string | null } {
    const sync = this.syncOf(level)
    if (sync !== 'pending') return { sync, needs_push: false, committed: null }
    const repo = this.fx.sync.find(r => r.level === level)
    if (repo) {
      repo.pending = [...new Set([...repo.pending, ...files])].sort()
      repo.ahead += 1
    }
    return { sync, needs_push: true, committed: (0x5a17c0 + (++this.counter) * 4099).toString(16) }
  }

  private board(level: unknown): Card[] | null {
    if (typeof level !== 'string') return null
    return this.fx.boards[level]?.cards ?? null
  }

  private kind(level: string): string {
    return level.startsWith('hive:') ? 'hive' : level
  }

  private move(data: Record<string, unknown>): MockResponse {
    const { level, slug, to } = data as { level: string; slug: string; to: string }
    if (typeof level !== 'string') return err(400, 'name the level')
    const cards = this.board(level)
    if (!cards) return err(404, `no level ${level}`)
    const columns = this.fx.boards[level]!.columns.map(c => (typeof c === 'string' ? c : c.id))
    if (!columns.includes(to)) return err(400, `unknown column ${String(to)}`)
    const found = cards.find(c => c.slug === slug)
    if (!found) return err(409, `no task ${String(slug)}`, `no task ${String(slug)}`)
    if (found.column === to) {
      return ok({ level: this.kind(level), slug, source: to, to, moved: false, committed: null, needs_push: false, notes: [`already in ${to}`], pointer: null, sync: 'none' })
    }
    const source = found.column
    let hiveSync: Record<string, unknown> | undefined
    let pointer: Record<string, unknown> | null = null
    if (found.pointer && found.pointer.state === 'ok') {
      const hive = this.fx.context.hives.find(h => h.repo === found.pointer!.hive)
      const hiveCard = hive ? this.board(hive.key)?.find(c => c.slug === found.pointer!.hive_slug) : undefined
      if (hive && hiveCard) {
        const from = hiveCard.column
        hiveCard.column = to
        hiveCard.folder = to
        hiveSync = this.commit(hive.key, [`tasks/${to}/${hiveCard.slug}.md`, `tasks/${from}/${hiveCard.slug}.md`])
        pointer = { ref: found.pointer.ref, hive: { level: 'hive', slug: hiveCard.slug, source: from, to, moved: true, ...hiveSync, notes: [], pointer: null } }
        found.pointer = { ...found.pointer, column: to }
        this.emit({ type: 'board', level: hive.key, changed: [hiveCard.slug], removed: [] })
      }
    }
    found.column = to
    found.folder = to
    const pathFrom = `tasks/${source}/${slug}.md`
    const pathTo = `tasks/${to}/${slug}.md`
    const written = this.commit(level, [pathTo, pathFrom])
    this.emit({ type: 'board', level, changed: [slug], removed: [] })
    return ok({
      level: this.kind(level), slug, source, to, path_from: pathFrom, path_to: pathTo, moved: true, notes: [], pointer,
      ...(hiveSync ? { hive_sync: hiveSync } : {}), ...written,
    })
  }

  private take(data: Record<string, unknown>): MockResponse {
    const raw = String(data['hive'] ?? '')
    const level = raw.startsWith('hive:') ? raw : `hive:${raw}`
    const slug = String(data['slug'] ?? '')
    const hiveCard = this.board(level)?.find(c => c.slug === slug)
    if (!hiveCard) return err(409, 'no such hive task', 'no such hive task')
    const repo = this.fx.context.hives.find(h => h.key === level)?.repo ?? level
    const flowie = this.fx.boards['flowie']!.cards
    if (!flowie.some(c => c.pointer?.hive_slug === slug)) {
      flowie.push({
        slug, folder: hiveCard.column, column: hiveCard.column, title: hiveCard.title, owner: hiveCard.owner, due: hiveCard.due, project: hiveCard.project,
        pointer: { ref: `hive:${repo}#${slug}`, hive: repo, hive_slug: slug, state: 'ok', column: hiveCard.column, title: hiveCard.title, owner: hiveCard.owner, due: hiveCard.due, project: hiveCard.project },
      })
    }
    this.emit({ type: 'board', level: 'flowie', changed: [slug], removed: [] })
    const path = `tasks/${hiveCard.column}/${slug}.md`
    return ok({ ref: `hive:${repo}#${slug}`, path, column: hiveCard.column, notes: [], ...this.commit('flowie', [path]) })
  }

  private add(data: Record<string, unknown>): MockResponse {
    const level = data['level']
    const title = data['title']
    if (typeof level !== 'string') return err(400, 'name the level')
    const cards = this.board(level)
    if (!cards) return err(404, `no level ${level}`)
    if (typeof title !== 'string' || !title.trim()) return err(400, 'a task needs a title')
    for (const key of Object.keys(data)) {
      if (!['level', 'column', 'notes', 'ctx', ...EDITABLE].includes(key)) return err(400, `the field ${key} cannot be set here`)
    }
    let slug = slugify(title)
    for (let i = 2; cards.some(c => c.slug === slug); i++) slug = `${slugify(title)}-${i}`
    const column = typeof data['column'] === 'string' ? data['column'] : 'inbox'
    cards.push({
      slug, folder: column, column, title: title.trim(),
      owner: typeof data['owner'] === 'string' ? data['owner'] : null,
      due: typeof data['due'] === 'string' ? data['due'] : null,
      project: level === 'project' ? this.fx.context.project?.card ?? null : null,
      tags: Array.isArray(data['tags']) ? (data['tags'] as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    })
    if (typeof data['notes'] === 'string') this.fx.notes[slug] = data['notes']
    const path = `tasks/${column}/${slug}.md`
    this.emit({ type: 'board', level, changed: [slug], removed: [] })
    return ok({ path, slug, notes: [], ...this.commit(level, [path]) })
  }

  private edit(data: Record<string, unknown>): MockResponse {
    const level = data['level']
    if (typeof level !== 'string') return err(400, 'name the level')
    const cards = this.board(level)
    if (!cards) return err(404, `no level ${level}`)
    const found = cards.find(c => c.slug === data['slug'])
    if (!found) return err(409, 'no such task', 'no such task')
    const fields = (data['fields'] ?? {}) as Record<string, unknown>
    for (const key of Object.keys(fields)) {
      if (!EDITABLE.includes(key)) return err(400, `the field ${key} cannot be edited here`)
    }
    const changed = Object.keys(fields).some(k => JSON.stringify((found as unknown as Record<string, unknown>)[k] ?? null) !== JSON.stringify(fields[k] ?? null))
    const path = `tasks/${found.column}/${found.slug}.md`
    if (!changed) return ok({ path, slug: found.slug, notes: [], owner: found.owner, sync: 'none', needs_push: false })
    Object.assign(found, fields)
    this.emit({ type: 'board', level, changed: [found.slug], removed: [] })
    return ok({ path, slug: found.slug, notes: [], owner: found.owner, ...this.commit(level, [path]) })
  }

  private push(data: Record<string, unknown>): MockResponse {
    if (data['confirm'] !== true) return err(400, 'a push needs confirm: true from the person', 'confirm')
    const level = data['level']
    if (typeof level !== 'string') return err(400, 'name the level')
    const repo = this.fx.sync.find(r => r.level === level)
    if (!repo) return err(404, `no level ${level}`)
    if (repo.pending.length === 0) return ok({ pushed: null, files: [], note: 'nothing is pending' })
    const files = Array.isArray(data['files']) ? [...new Set((data['files'] as unknown[]).map(String))].sort() : null
    if (!files || JSON.stringify(files) !== JSON.stringify([...repo.pending].sort())) {
      return err(409, 'the files differ from what is pending', 'pending-mismatch')
    }
    const pushed = (0xc0ffee + (++this.counter) * 7919).toString(16)
    Object.assign(repo, { pending: [], ahead: 0, state: 'synced', last: new Date().toISOString() })
    this.emit({ type: 'sync', ...repo })
    return ok({ pushed, files })
  }

  /** POST /api/sync/all: every level's files must be exactly what is pending there; then all of it leaves. */
  private syncAll(data: Record<string, unknown>, screen: boolean): MockResponse {
    if (screen) return err(403, 'not on a shared screen')
    if (data['confirm'] !== true) return err(400, 'sync needs confirm: true from the person', 'confirm')
    if (this.fx.sync.some(r => r.paused)) return err(409, 'the app is offline: switch it online first', 'offline')
    const given = (data['files'] ?? {}) as Record<string, unknown>
    if (typeof given !== 'object' || Array.isArray(given)) return err(400, 'files maps each level to its pending files')
    for (const level of Object.keys(given)) {
      if (!this.fx.sync.some(r => r.level === level)) return err(409, `${level} is not a repository this window syncs`)
    }
    for (const repo of this.fx.sync) {
      if (repo.level === 'project') continue
      const files = Array.isArray(given[repo.level]) ? [...new Set((given[repo.level] as unknown[]).map(String))].sort() : []
      if (JSON.stringify(files) !== JSON.stringify([...repo.pending].sort())) {
        return err(409, `${repo.level}: the files do not match what is pending: ${repo.pending.join(', ')}`, 'pending-mismatch')
      }
    }
    const results = []
    let sent = 0
    for (const repo of this.fx.sync) {
      const files = repo.level === 'project' ? [] : [...repo.pending]
      sent += files.length
      const pushed = files.length ? (0xc0ffee + (++this.counter) * 7919).toString(16) : null
      Object.assign(repo, { pending: [], ahead: repo.level === 'project' ? repo.ahead : 0, behind: 0, state: 'synced', last: new Date().toISOString() })
      this.emit({ type: 'sync', ...repo })
      results.push({ level: repo.level, pushed, files, state: 'synced' })
    }
    return ok({ results, sent, errors: [] })
  }

  private saveSettings(data: Record<string, unknown>): MockResponse {
    const settings = data['settings'] as Record<string, unknown> | undefined
    const user = data['user'] as Record<string, string | string[] | null> | undefined
    const written: string[] = []
    if (user) {
      for (const key of Object.keys(user)) {
        if (!USER_KEYS.includes(key)) return err(400, `unknown user.yaml key ${key}`)
        const allowed = USER_CHOICES[key]
        if (allowed && !allowed.includes(user[key] as string)) return err(400, `${key} is one of ${allowed.join(', ')}`)
      }
      Object.assign(this.fx.settings.user, user)
      if ('app_hives' in user) {
        const own = this.fx.context.hives.filter(h => !this.fx.otherHives.some(o => o.key === h.key))
        this.fx.context.hives = user['app_hives'] === 'all' ? [...own, ...this.fx.otherHives] : own
      }
      written.push(...Object.keys(user).sort())
    }
    if (settings) this.fx.settings.settings = { ...this.fx.settings.settings, ...settings }
    this.emit({ type: 'settings', level: 'flowie' })
    return ok({ settings: !!settings, user: written })
  }
}
