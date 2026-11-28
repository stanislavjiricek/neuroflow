// The mock of the AI area (skills/phase-app/scripts/app_area_ai.py and the server's /api/claude/ask):
// the same routes, shapes and refusals, in memory. A background job's lines are made at once and served
// on /api/jobs/{id}/stream by vite-plugin.ts; an agent run finishes after `agentDelayMs` (0: at once),
// moving its card to review exactly as the server's runner does.

import type { AgentBlock, AgentItem, ThreadRow } from '../api/ai'
import type { ApiError, Card } from '../api/types'
import { askObjectProblem } from '../views/ai/ask-object'
import type { Fixtures } from './fixtures'

export interface MockAnswer {
  status: number
  json: unknown
}

interface Job {
  lines: Record<string, unknown>[]
  code: number
  thread: string | null
}

const THREAD_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/
const MODES = ['session', 'background']
const DATA = ['none', 'pseudonymised', 'participant']
const ACTIONS = ['now', 'snooze', 'done', 'board', 'agent']
const OPEN = ['queued', 'running', 'waiting', 'sent', 'review']

function err(status: number, error: string, finding?: string): MockAnswer {
  const body: ApiError = finding ? { error, finding } : { error }
  return { status, json: body }
}

function ok(json: unknown): MockAnswer {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

/** A context whose `object` the server would refuse (app_area_ai.py → ask_object): its 400; null when it passes. */
function objectRefused(context: unknown): MockAnswer | null {
  if (!context || typeof context !== 'object' || !('object' in context)) return null
  const problem = askObjectProblem((context as Record<string, unknown>)['object'])
  return problem ? err(400, problem) : null
}

/** The lines `claude -p --output-format stream-json` prints for one answer. */
export function streamLines(text: string, tool?: string): Record<string, unknown>[] {
  const content: Record<string, unknown>[] = [{ type: 'text', text: text.split('\n')[0] }]
  if (tool) content.push({ type: 'tool_use', name: 'Read', input: { file_path: tool } })
  return [
    { type: 'system', subtype: 'init', session_id: 's-mock' },
    { type: 'assistant', message: { content } },
    { type: 'result', subtype: 'success', result: text, num_turns: 2, total_cost_usd: 0.03 },
  ]
}

export class AiMock {
  threads = new Map<string, (ThreadRow & { context?: unknown })[]>()
  jobs = new Map<string, Job>()
  items: (AgentItem & { key: string })[] = []
  parallel = 1
  triage: { at: string | null; suggestions: { id: string; action: string; why: string }[]; running: string | null } = { at: null, suggestions: [], running: null }
  /** the bridge requests this mock queued, for the tests */
  requests: { id: string; command: string }[] = []
  /** the projects (card ids) whose Claude Code session is live now: POST /__mock/session sets them */
  liveSessions = new Set<string>()
  private n = 0

  constructor(private readonly fx: () => Fixtures, private readonly emit: (event: Record<string, unknown>) => void,
    private readonly today: string, public agentDelayMs = 400) {
    this.seed()
  }

  private seed(): void {
    const at = (h: string) => `${this.today}T${h}:00Z`
    this.threads.set('t-20261126-a1b2c3', [
      { at: at('08:40'), role: 'user', text: 'Which participants still need ICA, and is any of them due this week?', via: 'background', job: 'j-000000000001', kind: 'ask' },
      { at: at('08:41'), role: 'assistant', text: 'Eighteen: sub-07 to sub-24. The task “Run ICA for sub-07 to sub-24” is due in five days; nothing else on the board depends on it this week.', via: 'background', job: 'j-000000000001', code: 0 },
    ])
    this.threads.set('t-20261127-d4e5f6', [
      { at: at('09:15'), role: 'user', text: 'Fix this (attention): One task is overdue: Share the channel map with the lab', via: 'session', kind: 'fix', request: 'r-000000000001' },
    ])
  }

  private id(prefix: string, width = 12): string {
    return `${prefix}${(++this.n).toString(16).padStart(width, '0')}`
  }

  private threadId(): string {
    return `t-${this.today.replace(/-/g, '')}-${(++this.n).toString(16).padStart(6, '0')}`
  }

  private job(lines: Record<string, unknown>[], thread: string | null = null): string {
    const job = this.id('j-')
    this.jobs.set(job, { lines, code: 0, thread })
    return job
  }

  /** The lines and the end of a job, for the SSE stream; null for an unknown job. */
  stream(job: string): Job | null {
    return this.jobs.get(job) ?? null
  }

  private bridge(command: string): string {
    const id = this.id('r-')
    this.requests.push({ id, command })
    return id
  }

  private projectCards(): Card[] {
    return this.fx().boards['project']?.cards ?? []
  }

  /** POST /api/claude/ask (the server's): a thread and a job whose answer streams. */
  ask(data: Record<string, unknown>, screen: boolean): MockAnswer {
    if (screen) return err(403, 'not on a shared screen')
    const prompt = data['prompt']
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20000) return err(400, 'prompt must be 1-20000 characters')
    const given = data['thread']
    if (given !== undefined && (typeof given !== 'string' || !THREAD_RE.test(given))) return err(400, 'thread must be a thread id (a-z, 0-9, -)')
    const bad = objectRefused(data['context'])
    if (bad) return bad
    const thread = (given as string | undefined) ?? this.threadId()
    const answer = `From the project memory: ${prompt.trim().slice(0, 60)} — the board and the sessions say the ICA run comes first.`
    const job = this.job(streamLines(answer, '.neuroflow/tasks/active/ica-remaining.md'), thread)
    const rows = this.threads.get(thread) ?? []
    rows.push({ at: new Date().toISOString(), role: 'user', text: prompt, via: 'background', job, context: data['context'] })
    rows.push({ at: new Date().toISOString(), role: 'assistant', text: answer, via: 'background', job, code: 0 })
    this.threads.set(thread, rows)
    return ok({ job, thread, stream: `/api/jobs/${job}/stream` })
  }

  handle(method: string, path: string, q: URLSearchParams, data: Record<string, unknown>, screen: boolean): MockAnswer | null {
    if (!path.startsWith('/api/ai/')) return null
    if (screen) return err(403, 'not on a shared screen')
    const route = `${method} ${path}`
    switch (route) {
      case 'GET /api/ai/threads':
        return ok({ threads: [...this.threads.entries()].map(([id, rows]) => {
          const first = rows.find(r => r.role === 'user') ?? rows[0]!
          const last = rows[rows.length - 1]!
          return { id, title: first.text.slice(0, 120), at: first.at, updated: last.at, turns: rows.length, kind: first.kind ?? 'ask', via: first.via, waiting: last.role === 'user' }
        }).sort((a, b) => b.updated.localeCompare(a.updated)) })
      case 'GET /api/ai/thread': {
        const id = q.get('id') ?? ''
        if (!THREAD_RE.test(id)) return err(400, 'id must be a thread id (a-z, 0-9, -)')
        const rows = this.threads.get(id)
        return rows ? ok({ id, rows: rows.map(({ context: _context, ...row }) => row) }) : err(404, 'no such thread')
      }
      case 'POST /api/ai/session':
      case 'POST /api/ai/fix': {
        const fix = path.endsWith('/fix')
        if (fix && !['finding', 'conflict', 'attention', 'sync', 'glia'].includes(String(data['kind']))) return err(400, 'kind is finding, conflict, attention, sync or glia')
        const text = fix ? data['text'] : data['prompt']
        if (typeof text !== 'string' || !text.trim()) return err(400, `${fix ? 'text' : 'prompt'} must be 1-${fix ? 2000 : 20000} characters`)
        const given = data['thread']
        if (!fix && given !== undefined && (typeof given !== 'string' || !THREAD_RE.test(given))) return err(400, 'thread must be a thread id (a-z, 0-9, -)')
        const bad = fix ? null : objectRefused(data['context'])
        if (bad) return bad
        const thread = (!fix && typeof given === 'string' ? given : null) ?? this.threadId()
        const request = this.bridge(`/neuroflow:app --ask ${thread}`)
        const prompt = fix ? `Fix this (${String(data['kind'])}${data['level'] ? `, ${String(data['level'])}` : ''}): ${text}` : text
        const rows = this.threads.get(thread) ?? []
        rows.push({ at: new Date().toISOString(), role: 'user', text: prompt, via: 'session', kind: fix ? 'fix' : 'ask', request })
        this.threads.set(thread, rows)
        this.emit({ type: 'job', job: null, state: 'queued', thread })
        return ok({ thread, request, queued: true })
      }
      case 'POST /api/ai/triage': {
        const items = data['items']
        if (!Array.isArray(items) || !items.length || items.length > 100) return err(400, 'items must list 1-100 inbox items')
        const suggestions = (items as Record<string, unknown>[]).filter(i => typeof i['id'] === 'string').map(i => {
          const due = typeof i['due'] === 'string' ? i['due'] : null
          const action = i['kind'] === 'conflict' || (due && due <= this.today) ? 'now' : i['kind'] === 'job' ? 'done' : i['kind'] === 'mention' ? 'snooze' : 'board'
          return { id: String(i['id']), action, why: action === 'now' ? 'It is due or blocks the sync.' : action === 'done' ? 'Nothing is left to do.' : action === 'snooze' ? 'Nothing waits on it today.' : 'Plan it on the board.' }
        }).filter(s => ACTIONS.includes(s.action))
        const job = this.job(streamLines(JSON.stringify(suggestions)))
        this.triage = { at: new Date().toISOString(), suggestions, running: null }
        return ok({ job, stream: `/api/jobs/${job}/stream`, thread: null })
      }
      case 'GET /api/ai/triage':
        return ok(this.triage)
      case 'POST /api/ai/health-draft': {
        const thread = this.threadId()
        const text = 'Status: at risk\nPreprocessing is on track: ICA for sub-07 to sub-24 is under way.\nThe channel map for the lab is three days overdue.\nNext: the ERP analysis from the frozen plan.'
        const job = this.job(streamLines(text), thread)
        this.threads.set(thread, [
          { at: new Date().toISOString(), role: 'user', text: 'Draft a health update for oddball-eeg', via: 'background', kind: 'health' },
          { at: new Date().toISOString(), role: 'assistant', text, via: 'background', job, code: 0, kind: 'health' },
        ])
        return ok({ job, stream: `/api/jobs/${job}/stream`, thread })
      }
      case 'GET /api/ai/agent':
        return ok({ project: true, parallel: this.parallel, items: this.items.map(({ key: _key, ...item }) => item) })
      case 'POST /api/ai/agent/assign':
        return this.assign(data)
      case 'POST /api/ai/give':
        return this.give(data)
      case 'POST /api/ai/agent/settings': {
        const parallel = data['parallel']
        if (typeof parallel !== 'number' || !Number.isInteger(parallel) || parallel < 1 || parallel > 3) return err(400, 'parallel is 1-3')
        this.parallel = parallel
        this.pump()
        return ok({ parallel })
      }
      case 'GET /api/ai/agent/diff':
      case 'GET /api/ai/agent/log': {
        const item = this.item(q.get('slug'))
        if ('json' in item) return item
        if (path.endsWith('/log')) {
          return ok({ slug: item.slug, job: item.job ?? null, running: item.state === 'running', lines: item.job ? this.jobs.get(item.job)?.lines ?? [] : [] })
        }
        const files = item.files ?? []
        const patch = files.length ? `diff --git a/${files[0]!.path} b/${files[0]!.path}\nnew file mode 100644\n--- /dev/null\n+++ b/${files[0]!.path}\n@@ -0,0 +1,3 @@\n+import mne\n+evoked = mne.read_evokeds('derivatives/erp-ave.fif')\n+evoked[0].plot_joint()\n` : ''
        return ok({ slug: item.slug, branch: `agent/${item.slug}`, base: 'a1b2c3d4e5f6', files, patch, truncated: false })
      }
      default:
        break
    }
    const action = /^POST \/api\/ai\/agent\/(accept|changes|reject|cancel|retry)$/.exec(route)?.[1]
    return action ? this.act(action, data) : err(404, `no route ${path}`)
  }

  private item(slug: unknown): (AgentItem & { key: string }) | MockAnswer {
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return err(400, 'slug must be a task slug (a-z, 0-9, -)')
    return this.items.find(i => i.slug === slug) ?? err(404, `${slug} is not in the agent's queue here`)
  }

  private move(card: Card, to: string): void {
    if (card.column === to) return
    card.column = to
    card.folder = to
    this.emit({ type: 'board', level: 'project', changed: [card.slug], removed: [] })
  }

  private assign(data: Record<string, unknown>): MockAnswer {
    const mode = data['mode'] ?? 'background'
    if (!MODES.includes(String(mode))) return err(409, `agent mode ${String(mode)} is session or background`, `agent mode ${String(mode)} is session or background`)
    const dataKind = data['data'] ?? 'none'
    if (!DATA.includes(String(dataKind))) return err(409, 'agent data is none, pseudonymised or participant')
    if (dataKind === 'participant') return err(409, 'ai_processing is none: the model may not read this data — ask the person to record the approval with /neuroflow:ethics', 'ai-processing')
    const tools = Array.isArray(data['tools']) ? (data['tools'] as unknown[]).map(String) : ['Read', 'Glob', 'Grep', 'Edit', 'Write']
    if (tools.some(t => t === 'Bash' || /git\s.*(push|commit)/.test(t))) return err(409, 'agent tools: that allows any shell command or a push — name a pattern', 'tools')
    const cards = this.projectCards()
    let card: Card | undefined
    let from = 'inbox'
    if (data['slug'] !== undefined) {
      const slug = data['slug']
      if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return err(400, 'slug must be a task slug (a-z, 0-9, -)')
      const open = this.items.find(i => i.slug === slug && OPEN.includes(i.state))
      if (open) return err(409, `${slug} is the agent's already (${open.state})`, 'queued')
      card = cards.find(c => c.slug === slug)
      if (!card) return err(409, `no task '${slug}' on this board`, `no task '${slug}' on this board`)
      from = ['active', 'review', 'done', 'archive'].includes(card.column) ? 'ready' : card.column
    } else {
      const title = data['title']
      if (typeof title !== 'string' || !title.trim()) return err(400, 'title must be 1-200 characters')
      let slug = title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'task'
      for (let i = 2; cards.some(c => c.slug === slug); i++) slug = `${slug.replace(/-\d+$/, '')}-${i}`
      card = { slug, folder: 'inbox', column: 'inbox', title: title.trim(), owner: null, due: typeof data['due'] === 'string' ? data['due'] : null, project: null, tags: Array.isArray(data['tags']) ? (data['tags'] as string[]) : [] }
      cards.push(card)
    }
    const limits = Array.isArray(data['limits']) ? data['limits'] : [{ metric: 'turns', max: 40, per: 'run' }, { metric: 'minutes', max: 30, per: 'run' }]
    card.owner = 'agent'
    card.agent = { mode: mode as 'session' | 'background', tools, limits: limits as AgentBlock['limits'], data: dataKind as AgentBlock['data'] }
    if (typeof data['notes'] === 'string' && data['notes'].trim()) {
      const notes = this.fx().notes
      notes[card.slug] = `${notes[card.slug] ? `${notes[card.slug]}\n\n` : ''}${data['notes'].trim()}`
    }
    this.items = this.items.filter(i => i.slug !== card!.slug)
    const now = new Date().toISOString()
    const item: AgentItem & { key: string } = {
      key: `mock:${card.slug}`, slug: card.slug, title: card.title, state: 'queued', mode: mode as 'session' | 'background', run: 1,
      branch: `agent/${card.slug}`, created: now, updated: now, from_column: from,
    }
    if (mode === 'session') {
      item.state = 'sent'
      item.request = this.bridge(`/neuroflow:tasks --agent ${card.slug}`)
    }
    this.items.push(item)
    this.emit({ type: 'board', level: 'project', changed: [card.slug], removed: [] })
    this.pump()
    return ok({ slug: card.slug, state: item.state, mode, request: item.request ?? null, sync: 'local', needs_push: false })
  }

  /** POST /api/ai/give {project?, slug | title+notes, object?, to?}: the contract's routing. `auto` goes to the live
   *  session of the project when the mock says one is live (POST /__mock/session), else to the background queue; a
   *  title makes a new project task first. The mock keeps one project board: every registered project's tasks land
   *  there. Answers {route, slug, project, item}. */
  give(data: Record<string, unknown>): MockAnswer {
    const fx = this.fx()
    const here = fx.context.project?.card ?? null
    const known = new Set(fx.home.projects.map(p => p.card).filter((c): c is string => !!c))
    const given = data['project']
    if (given !== undefined && (typeof given !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(given))) return err(400, "project must be a project's card id")
    const project = (given as string | undefined) ?? here
    if (!project) return err(404, 'no project here: name one (project) or open the app in a project')
    if (!known.has(project)) return err(404, `no project ${project} registered on this machine`)
    const to = data['to'] ?? 'auto'
    if (!['auto', 'session', 'background'].includes(String(to))) return err(400, 'to is auto, session or background')
    if (data['object'] !== undefined) {
      const problem = askObjectProblem(data['object'])
      if (problem) return err(400, problem)
    }
    const live = this.liveSessions.has(project)
    if (to === 'session' && !live) return err(409, `no live Claude Code session in ${project} now`, 'no-session')
    const route = to === 'session' || (to === 'auto' && live) ? 'session' : 'background'
    let target: Record<string, unknown>
    if (data['slug'] !== undefined) {
      target = { slug: data['slug'] }
    } else {
      const title = data['title']
      if (typeof title !== 'string' || !title.trim() || title.length > 200) return err(400, 'title must be 1-200 characters')
      const notes = data['notes']
      if (notes !== undefined && (typeof notes !== 'string' || notes.length > 4000)) return err(400, 'notes must be at most 4000 characters')
      target = { title, ...(typeof notes === 'string' ? { notes } : {}) }
    }
    const answer = this.assign({ ...target, mode: route })
    if (answer.status !== 200) return answer
    const slug = (answer.json as { slug: string }).slug
    const { key: _key, ...item } = this.items.find(i => i.slug === slug)!
    return ok({ route, slug, project, item })
  }

  /** Starts queued background runs, up to `parallel` at a time. */
  private pump(): void {
    let busy = this.items.filter(i => i.state === 'running').length
    for (const item of this.items) {
      if (busy >= this.parallel) break
      if (item.state !== 'queued' || item.mode !== 'background') continue
      busy++
      const card = this.projectCards().find(c => c.slug === item.slug)
      const run = item.run ?? 1
      const report = `Plotted the grand-average ERPs at Fz, Cz and Pz from the 0.1–40 Hz data (run ${run}).\n\n## Open questions\n- Which baseline window: −200 to 0 ms or −100 to 0 ms?`
      item.state = 'running'
      item.job = this.job(streamLines(report, 'derivatives/erp-ave.fif'))
      item.updated = new Date().toISOString()
      if (card) this.move(card, 'active')
      this.emit({ type: 'job', job: item.job, state: 'running', agent: item.slug, agent_state: 'running' })
      const finish = () => this.finish(item.slug, report)
      if (this.agentDelayMs <= 0) finish()
      else setTimeout(finish, this.agentDelayMs)
    }
  }

  /** The run is over: the card goes to review with the summary, the questions and the changed files. */
  finish(slug: string, report: string): void {
    const item = this.items.find(i => i.slug === slug)
    if (!item || item.state !== 'running') return
    const card = this.projectCards().find(c => c.slug === slug)
    const [summary, questions] = report.split('\n\n## Open questions\n')
    Object.assign(item, {
      state: 'review', summary, questions: (questions ?? '').split('\n').map(l => l.replace(/^- /, '')).filter(Boolean),
      files: [{ path: 'analysis/plot_erps.py', added: 3, removed: 0 }], status: 'done', updated: new Date().toISOString(),
    })
    if (card) this.move(card, 'review')
    this.emit({ type: 'job', job: item.job, state: 'done', code: 0, agent: slug, agent_state: 'review' })
    this.pump()
  }

  private act(action: string, data: Record<string, unknown>): MockAnswer {
    const found = this.item(data['slug'])
    if ('json' in found) return found
    const item = found
    const card = this.projectCards().find(c => c.slug === item.slug)
    const need: Record<string, string[]> = { accept: ['review'], changes: ['review'], reject: ['review', 'waiting'], cancel: ['queued', 'running', 'waiting', 'sent'], retry: ['waiting', 'queued'] }
    if (!need[action]!.includes(item.state)) return err(409, `${item.slug} is not ${action === 'cancel' ? 'waiting or running' : 'waiting for review'}`, 'state')
    if (action === 'changes') {
      const comments = data['comments']
      if (typeof comments !== 'string' || !comments.trim()) return err(400, 'comments must be 1-4000 characters')
      item.run = (item.run ?? 1) + 1
      item.state = item.mode === 'session' ? 'sent' : 'queued'
      this.pump()
      return ok({ slug: item.slug, state: item.state, run: item.run })
    }
    if (action === 'retry') {
      item.state = 'queued'
      this.pump()
      return ok({ slug: item.slug, state: 'queued' })
    }
    const back = (to: string) => {
      if (!card) return
      card.owner = null
      delete card.agent
      this.move(card, to)
    }
    if (action === 'accept') {
      item.state = 'accepted'
      if (card) this.move(card, 'done')
      return ok({ slug: item.slug, state: 'accepted', merged_into: 'main', sync: 'local', needs_push: false })
    }
    item.state = action === 'reject' ? 'rejected' : 'cancelled'
    back(item.from_column ?? 'ready')
    this.pump()
    return ok({ slug: item.slug, state: item.state })
  }
}
