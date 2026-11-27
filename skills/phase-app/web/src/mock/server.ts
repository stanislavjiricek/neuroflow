// The mock API: the whole contract v1 (plan 10a) in memory, for development, unit tests and the
// end-to-end tests. It runs in Node (the Vite dev and preview servers mount it, see vite-plugin.ts)
// and has no browser code. Writes behave like the scripts: a project-level move never commits; a
// flowie or hive move commits and needs a push, which only POST /api/push {confirm: true} sends.

import type {
  ApiError, Card, CommandInfo, MoveResult, PendingPush, PushResult, Settings, WriteResult,
} from '../api/types'
import { makeFixtures, type Fixtures } from './fixtures'

export interface MockResponse {
  status: number
  json: unknown
}

export type Listener = (event: Record<string, unknown>) => void

export interface MockOptions {
  today?: string
  commands?: CommandInfo[]
}

const MAX_BODY = 64 * 1024
/** user.yaml consents: the app shows them and never writes them. */
export const CONSENT_KEYS = ['auto_issue_reporting', 'live_sync', 'glia', 'wiki_auto']

function err(status: number, error: string, finding?: string): MockResponse {
  const body: ApiError = finding ? { error, finding } : { error }
  return { status, json: body }
}

function ok(json: unknown): MockResponse {
  return { status: 200, json }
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
  private pending: Record<string, PendingPush> = {}
  private listeners = new Set<Listener>()
  private shaCounter = 0
  readonly today: string
  private readonly commands: CommandInfo[] | undefined

  constructor(options: MockOptions = {}) {
    this.today = options.today ?? new Date().toISOString().slice(0, 10)
    this.commands = options.commands
    this.reset()
  }

  reset(): void {
    this.fx = makeFixtures(this.today, this.commands)
    this.pending = {}
    this.shaCounter = 0
  }

  get fixtures(): Fixtures {
    return this.fx
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: Record<string, unknown>): void {
    for (const listener of this.listeners) listener(event)
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  /** One request. `url` is a path with its query; `body` the raw request body, if any. */
  handle(method: string, url: string, body?: string): MockResponse {
    const parsed = new URL(url, 'http://127.0.0.1')
    const path = parsed.pathname
    const q = parsed.searchParams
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
    const screen = q.get('screen') === '1'
    const route = `${method} ${path}`
    switch (route) {
      case 'GET /api/context':
        return ok({ ...this.fx.context, screen })
      case 'GET /api/home':
        return ok(screen ? { ...this.fx.home, flowie: null } : this.fx.home)
      case 'GET /api/project':
        return ok(this.fx.project)
      case 'GET /api/reasoning': {
        const phase = q.get('phase') ?? ''
        if (!/^[a-z-]{1,40}$/.test(phase)) return err(400, 'unknown phase')
        return ok({ phase, entries: this.fx.reasoning[phase] ?? [] })
      }
      case 'GET /api/board': {
        const level = q.get('level') ?? 'project'
        if (screen && level === 'flowie') return err(403, 'the flowie is private on a shared screen')
        const board = this.fx.boards[level]
        return board ? ok(board) : err(404, `no board for level ${level}`)
      }
      case 'GET /api/task': {
        const level = q.get('level') ?? ''
        const slug = q.get('slug') ?? ''
        const found = this.fx.boards[level]?.cards.find(c => c.slug === slug)
        if (!found) return err(404, 'no such task')
        return ok({
          card: found,
          notes: found.slug === 'ica-remaining'
            ? 'Use the 1 Hz copy for fitting.\n\nLabel components with the lab’s checklist before removing any.'
            : '',
          history: [
            { sha: 'a1b2c3d', at: `${found.updated ?? this.today}T09:00:00Z`, subject: `tasks: move ${found.slug} → ${found.column}`, author: found.owner ?? 'jana' },
          ],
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
      case 'GET /api/push': {
        const level = q.get('level') ?? ''
        return ok(this.pending[level] ?? { level, remote: this.remoteOf(level), commits: [], files: [] })
      }
      case 'POST /api/push':
        return this.push(data)
      case 'GET /api/meetings':
        return ok({ level: q.get('level') ?? 'project', meetings: [] })
      case 'GET /api/meeting':
      case 'GET /api/wiki/page': {
        const p = q.get('file') ?? q.get('path') ?? ''
        if (!safePath(p)) return err(400, 'the path leaves the level')
        return err(404, 'not in this release of the mock')
      }
      case 'GET /api/wiki':
        return ok({ level: q.get('level') ?? 'project', pages: [] })
      case 'GET /api/search':
        return ok({ command: 'query', query: q.get('q') ?? '', scope: q.get('scope') ?? 'all', backend: 'fts', hits: [], ms: 3 })
      case 'GET /api/glia':
        return ok(this.fx.glia)
      case 'GET /api/commands':
        return ok(this.fx.commands)
      case 'GET /api/news':
        return ok(this.fx.news)
      case 'GET /api/settings':
        return ok(this.fx.settings)
      case 'POST /api/settings':
        return this.saveSettings(data)
      case 'GET /api/sync':
        return ok({ repos: this.fx.sync })
      case 'GET /api/inbox':
        return ok({ items: screen ? [] : this.fx.inbox })
      case 'POST /api/bridge': {
        const command = data['command']
        if (typeof command !== 'string' || !command.startsWith('/')) return err(400, 'a command starts with /')
        return ok({ queued: true, id: `r-${++this.shaCounter}` })
      }
      case 'POST /api/claude/ask':
        return ok({ job: `job-${++this.shaCounter}` })
      default:
        return err(404, `no route ${route}`)
    }
  }

  private remoteOf(level: string): string {
    if (level === 'flowie') return 'jana/flowie'
    if (level.startsWith('hive:')) return this.fx.context.hives.find(h => `hive:${h.key}` === level)?.repo ?? level
    return 'origin'
  }

  private sha(): string {
    this.shaCounter += 1
    return (0x5a17c0 + this.shaCounter * 4099).toString(16).padStart(7, '0').slice(0, 7)
  }

  private commit(level: string, subject: string, file: string): string | null {
    if (level === 'project' || level.startsWith('repo:')) return null
    const sha = this.sha()
    const pending = this.pending[level] ?? { level, remote: this.remoteOf(level), commits: [], files: [] }
    pending.commits.push({ sha, subject })
    if (!pending.files.includes(file)) pending.files.push(file)
    this.pending[level] = pending
    return sha
  }

  private board(level: unknown): Card[] | null {
    if (typeof level !== 'string') return null
    return this.fx.boards[level]?.cards ?? null
  }

  private move(data: Record<string, unknown>): MockResponse {
    const { level, slug, to } = data as { level: string; slug: string; to: string }
    const cards = this.board(level)
    if (!cards) return err(400, 'unknown level')
    const columns = (this.fx.boards[level]!.columns).map(c => (typeof c === 'string' ? c : c.id))
    if (!columns.includes(to)) return err(400, `unknown column ${String(to)}`)
    const found = cards.find(c => c.slug === slug)
    if (!found) return { status: 422, json: { error: 'no such task', finding: `no task ${String(slug)} at ${level}` } }
    if (found.column === to) {
      const same: MoveResult = { level, slug, source: to, to, moved: false, committed: null, needs_push: false, notes: [`already in ${to}`], pointer: null }
      return ok(same)
    }
    const source = found.column
    const pathFrom = `tasks/${source}/${slug}.md`
    const pathTo = `tasks/${to}/${slug}.md`
    let pointer: MoveResult['pointer'] = null
    if (found.pointer && found.pointer.state === 'ok') {
      const hiveLevel = `hive:${found.pointer.hive.split('/')[0]}`
      const hiveCard = this.board(hiveLevel)?.find(c => c.slug === found.pointer!.hive_slug)
      if (hiveCard) {
        const hiveSource = hiveCard.column
        hiveCard.column = to
        hiveCard.folder = to
        const committed = this.commit(hiveLevel, `tasks: move ${hiveCard.slug} → ${to}`, `tasks/${to}/${hiveCard.slug}.md`)
        this.addFile(hiveLevel, `tasks/${hiveSource}/${hiveCard.slug}.md`)
        pointer = {
          ref: found.pointer.ref,
          hive: { level: hiveLevel, slug: hiveCard.slug, source: hiveSource, to, moved: true, committed, needs_push: true, notes: [], pointer: null },
        }
        found.pointer = { ...found.pointer, column: to }
        found.team_state = to
      }
    }
    found.column = to
    found.folder = to
    found.updated = this.today
    const committed = this.commit(level, `tasks: move ${slug} → ${to}`, pathTo)
    if (committed) this.addFile(level, pathFrom)
    const result: MoveResult = {
      level, slug, source, to, path_from: pathFrom, path_to: pathTo, moved: true,
      committed, needs_push: committed !== null, notes: [], pointer,
    }
    this.emit({ type: 'board', level, op: 'upsert', card: found })
    return ok(result)
  }

  private addFile(level: string, file: string): void {
    const pending = this.pending[level]
    if (pending && !pending.files.includes(file)) pending.files.push(file)
  }

  private take(data: Record<string, unknown>): MockResponse {
    const { hive, slug } = data as { hive: string; slug: string }
    const level = `hive:${hive}`
    const hiveCard = this.board(level)?.find(c => c.slug === slug)
    if (!hiveCard) return err(422, 'no such hive task')
    const flowie = this.fx.boards['flowie']!.cards
    const repo = this.remoteOf(level)
    if (!flowie.some(c => c.pointer?.hive_slug === slug)) {
      flowie.push({
        slug, folder: hiveCard.column, column: hiveCard.column, title: hiveCard.title, owner: hiveCard.owner,
        due: hiveCard.due, project: hiveCard.project, team_state: hiveCard.column,
        pointer: { ref: `hive:${repo}#${slug}`, hive: repo, hive_slug: slug, state: 'ok', column: hiveCard.column, title: hiveCard.title, owner: hiveCard.owner, due: hiveCard.due, project: hiveCard.project },
      })
    }
    const path = `tasks/${hiveCard.column}/${slug}.md`
    const committed = this.commit('flowie', `tasks: take ${slug}`, path)
    return ok({ ref: `hive:${repo}#${slug}`, path, column: hiveCard.column, committed, needs_push: true, notes: [] })
  }

  private add(data: Record<string, unknown>): MockResponse {
    const level = data['level']
    const title = data['title']
    const cards = this.board(level)
    if (!cards || typeof level !== 'string') return err(400, 'unknown level')
    if (typeof title !== 'string' || !title.trim()) return err(400, 'a task needs a title')
    let slug = slugify(title)
    for (let i = 2; cards.some(c => c.slug === slug); i++) slug = `${slugify(title)}-${i}`
    const column = typeof data['column'] === 'string' ? data['column'] : 'inbox'
    const newCard: Card = {
      slug, folder: column, column, title: title.trim(),
      owner: typeof data['owner'] === 'string' ? data['owner'] : null,
      due: typeof data['due'] === 'string' ? data['due'] : null,
      project: level === 'project' ? this.fx.context.project?.card ?? null : null,
      tags: Array.isArray(data['tags']) ? (data['tags'] as unknown[]).filter((t): t is string => typeof t === 'string') : [],
      created: this.today, updated: this.today,
    }
    cards.push(newCard)
    const path = `tasks/${column}/${slug}.md`
    const committed = this.commit(level, `tasks: add ${slug}`, path)
    const result: WriteResult = { level, slug, path, column, committed, needs_push: committed !== null, card: newCard }
    this.emit({ type: 'board', level, op: 'upsert', card: newCard })
    return ok(result)
  }

  private edit(data: Record<string, unknown>): MockResponse {
    const level = data['level']
    const cards = this.board(level)
    if (!cards || typeof level !== 'string') return err(400, 'unknown level')
    const found = cards.find(c => c.slug === data['slug'])
    if (!found) return err(422, 'no such task')
    const fields = (data['fields'] ?? {}) as Record<string, unknown>
    const allowed = ['title', 'owner', 'due', 'tags', 'meeting_item', 'meeting_note', 'phase'] as const
    for (const key of Object.keys(fields)) {
      if (!(allowed as readonly string[]).includes(key)) return err(400, `the field ${key} cannot be edited here`)
    }
    Object.assign(found, fields, { updated: this.today })
    const path = `tasks/${found.column}/${found.slug}.md`
    const committed = this.commit(level, `tasks: edit ${found.slug}`, path)
    const result: WriteResult = { level, slug: found.slug, path, committed, needs_push: committed !== null, card: found }
    this.emit({ type: 'board', level, op: 'upsert', card: found })
    return ok(result)
  }

  private push(data: Record<string, unknown>): MockResponse {
    if (data['confirm'] !== true) return err(400, 'a push needs confirm: true', 'EGRESS-CONFIRM: the person has not said yes')
    const level = data['level']
    if (typeof level !== 'string') return err(400, 'unknown level')
    const pending = this.pending[level]
    const files = Array.isArray(data['files']) ? [...(data['files'] as string[])].sort() : null
    if (!pending || pending.commits.length === 0) return err(409, 'nothing to push')
    if (!files || JSON.stringify(files) !== JSON.stringify([...pending.files].sort())) {
      return err(409, 'the files differ from what is pending', 'reopen the dialog: something changed since it opened')
    }
    const result: PushResult = { pushed: true, level, commits: pending.commits.length }
    delete this.pending[level]
    this.emit({ type: 'sync', level, repo: { ...(this.fx.sync.find(s => s.level === level) ?? { key: level, state: 'synced', ahead: 0, behind: 0, last: null }), state: 'synced', ahead: 0 } })
    return ok(result)
  }

  private saveSettings(data: Record<string, unknown>): MockResponse {
    const app = data['app'] as Settings['app'] | undefined
    const user = data['user'] as Settings['user'] | undefined
    if (user) {
      for (const key of Object.keys(user)) {
        if (CONSENT_KEYS.includes(key)) return err(403, `${key} is a consent: change it in Claude Code`)
        if (!(key in this.fx.settings.user)) return err(400, `unknown user.yaml key ${key}`)
      }
      this.fx.settings.user = { ...this.fx.settings.user, ...user }
    }
    if (app) this.fx.settings.app = { ...this.fx.settings.app, ...app }
    return ok(this.fx.settings)
  }
}
