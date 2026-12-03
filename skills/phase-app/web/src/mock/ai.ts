// The mock of the AI area (skills/phase-app/scripts/app_area_ai.py and the server's /api/claude/ask):
// the same routes, shapes and refusals, in memory. A background job's lines are made at once and served
// on /api/jobs/{id}/stream by vite-plugin.ts; an agent run finishes after `agentDelayMs` (0: at once),
// moving its card to review exactly as the server's runner does. The command centre's routes (centre, sessions,
// give, the budget) answer for two projects on this machine: the window's own and `second-study`, whose seed waits
// with a question, a blocked run and one accepted today.

import type { AgentBlock, AgentItem, ThreadRow } from '../api/ai'
import type { ApiError, Card } from '../api/types'
import { askObjectProblem } from '../views/ai/ask-object'
import type { Fixtures } from './fixtures'
import type { GliasMock } from './glias'
import type { MachinesMock } from './machines'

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
const OPEN = ['queued', 'running', 'waiting', 'sent', 'review', 'blocked']
/** the window's project: its card id (local-projects.json) and its name */
const HERE = { project: 'oddball-eeg', name: 'oddball-eeg' }
/** another project on this machine, where the seed has a question, a blocked run and one accepted today */
const OTHER = { project: 'second-study', name: 'Second Study' }
const DEFAULT_LIMITS = [{ metric: 'turns', max: 40, per: 'run' }, { metric: 'minutes', max: 30, per: 'run' }]

type MockItem = AgentItem & { key: string; usd?: number; turns?: number; limits?: AgentBlock['limits'] }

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

/** A new task's slug from its title, as tasks.py makes it: `-2`, `-3` … when the board has it already. */
function slugOf(title: string, cards: Card[]): string {
  const base = title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'task'
  let slug = base
  for (let i = 2; cards.some(c => c.slug === slug); i++) slug = `${base}-${i}`
  return slug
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
  items: MockItem[] = []
  parallel = 1
  /** USD a day for the background runs (null: none) and what they cost today */
  budget: number | null = null
  spent = 0
  /** the live Claude Code sessions (the mod's heartbeats), per project */
  sessions: { project: string | null; root_key: string; at: string }[] = []
  triage: { at: string | null; suggestions: { id: string; action: string; why: string }[]; running: string | null } = { at: null, suggestions: [], running: null }
  /** the bridge requests this mock queued, for the tests */
  requests: { id: string; command: string }[] = []
  /** the projects (card ids) whose Claude Code session is live now: POST /__mock/session sets them */
  liveSessions = new Set<string>()
  /** the other machines: their reachable items join the command centre, a give `to: machine` goes there */
  machines: MachinesMock | null = null
  /** the person's glias: their running tasks, inboxes and results join the command centre */
  glias: GliasMock | null = null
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
    const other = (slug: string, title: string, extra: Partial<MockItem>): MockItem => ({
      key: `b7e2a9c40d11:${slug}`, slug, title, mode: 'background', run: 1, branch: `agent/${slug}`, created: at('07:00'),
      updated: at('08:30'), started: at('07:05'), finished: at('08:30'), project: OTHER.project, project_name: OTHER.name,
      turns: 12, usd: 0.41, limits: DEFAULT_LIMITS, state: 'review', ...extra,
    })
    this.items.push(
      other('score-questionnaires', 'Score the questionnaires', {
        outcome: 'question', status: 'done', summary: 'Scored the PANAS and the STAI for all 24 participants into derivatives/questionnaires.tsv.',
        questions: ['Two STAI forms have a missing item: impute the mean, or leave the score empty?'],
        files: [{ path: 'analysis/score_questionnaires.py', added: 48, removed: 0 }],
      }),
      other('epoch-sleep-data', 'Epoch the sleep recordings', {
        state: 'blocked', outcome: 'blocked', reason: 'The scoring files for nights 3 and 4 are not in sourcedata/.', turns: 6, usd: 0.18,
        summary: 'Read the montage and the first two nights.', files: [],
      }),
      other('rename-channels', 'Rename the channels to 10-20 labels', {
        state: 'accepted', outcome: 'review', updated: at('09:00'), turns: 4, usd: 0.09, summary: 'Renamed 64 channels.',
      }),
    )
    this.spent = 0.68
    this.sessions = [{ project: OTHER.project, root_key: 'b7e2a9c40d11', at: at('09:59') }]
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
      case 'GET /api/ai/agent': {
        const all = q.get('all') === '1'
        const project = all ? null : (q.get('project') ?? HERE.project)
        if (project !== null && ![HERE.project, OTHER.project].includes(project)) return err(404, `no project ${project} on this machine (local-projects.json)`, 'unknown-project')
        const items = this.items.filter(i => project === null || i.project === project).map(i => this.view(i))
        return ok({ project: true, all, parallel: this.parallel, ...this.spend(), items, ...(project ? { live_session: this.live(project) } : {}) })
      }
      case 'GET /api/ai/centre':
        return ok({
          items: [
            ...this.items.filter(i => OPEN.includes(i.state) || (i.updated ?? '').startsWith(this.today)).map(i => this.centreItem(i)),
            ...(this.machines?.centreItems() ?? []),
            ...(this.glias?.centreItems() ?? []),
          ],
          ...this.spend(), parallel: this.parallel, sessions: this.sessions,
        })
      case 'GET /api/ai/sessions':
        return ok(this.sessions)
      case 'POST /api/ai/give':
        return this.give(data)
      case 'POST /api/ai/request':
        return this.request(data)
      case 'POST /api/ai/agent/assign':
        return this.assign(data)
      case 'POST /api/ai/agent/settings': {
        if (!('parallel' in data) && !('agent_budget_usd_day' in data)) return err(400, 'send parallel or agent_budget_usd_day')
        const parallel = data['parallel']
        if ('parallel' in data && (typeof parallel !== 'number' || !Number.isInteger(parallel) || parallel < 1 || parallel > 3)) return err(400, 'parallel is 1-3')
        const budget = data['agent_budget_usd_day']
        if ('agent_budget_usd_day' in data && budget !== null && (typeof budget !== 'number' || budget < 0 || budget > 10000)) return err(400, 'agent_budget_usd_day is 0-10000 USD, or null for none')
        if ('parallel' in data) this.parallel = parallel as number
        if ('agent_budget_usd_day' in data) this.budget = budget ? Math.round((budget as number) * 100) / 100 : null
        this.pump()
        return ok({ parallel: this.parallel, agent_budget_usd_day: this.budget })
      }
      case 'GET /api/ai/agent/diff':
      case 'GET /api/ai/agent/log': {
        const item = this.item(q.get('slug'), q.get('project'))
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

  private item(slug: unknown, project?: unknown): MockItem | MockAnswer {
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return err(400, 'slug must be a task slug (a-z, 0-9, -)')
    const where = typeof project === 'string' && project ? project : HERE.project
    if (![HERE.project, OTHER.project].includes(where)) return err(404, `no project ${where} on this machine (local-projects.json)`, 'unknown-project')
    return this.items.find(i => i.slug === slug && i.project === where) ?? err(404, `${slug} is not in the agent's queue here`)
  }

  private spend(): { spent_today: number; budget_today: number | null; held: 'budget' | null } {
    return { spent_today: Math.round(this.spent * 100) / 100, budget_today: this.budget, held: this.budget !== null && this.spent >= this.budget ? 'budget' : null }
  }

  private live(project: string): boolean {
    return this.sessions.some(s => s.project === project) || this.liveSessions.has(project)
  }

  /** A queue item as GET /api/ai/agent shows it: no usage, no limits. */
  private view(item: MockItem): AgentItem {
    const { usd: _usd, turns: _turns, limits: _limits, ...rest } = item
    return rest
  }

  /** A queue item as the command centre shows it: its last run's turns and cost, its limits, a running run's last steps. */
  private centreItem(item: MockItem): Record<string, unknown> {
    const lines = item.state === 'running' && item.job ? this.jobs.get(item.job)?.lines ?? [] : []
    const steps = lines.filter(l => l['type'] === 'assistant').map(l => {
      const content = ((l['message'] as { content?: Record<string, unknown>[] } | undefined)?.content ?? [])
      return content.map(p => p['type'] === 'tool_use' ? `${String(p['name'])} ${String((p['input'] as Record<string, unknown> | undefined)?.['file_path'] ?? '')}`.trim() : String(p['text'] ?? '')).join(' · ')
    }).filter(Boolean).slice(-6)
    return { ...item, project: item.project ?? HERE.project, project_name: item.project_name ?? HERE.name, usd: item.usd ?? 0, turns: item.turns ?? 0, limits: item.limits ?? [], log_tail: steps }
  }

  /** POST /api/ai/give: auto goes to the project's live session when there is one, else to the background. */
  private give(data: Record<string, unknown>): MockAnswer {
    const to = data['to'] ?? 'auto'
    if (!['auto', 'session', 'background', 'machine'].includes(String(to))) return err(400, 'to is one of auto, session, background, machine')
    if (to === 'machine') {
      const obj = data['object'] as Record<string, unknown> | undefined
      const problem = obj === undefined ? null : askObjectProblem(obj)
      if (problem) return err(400, problem)
      return this.machines ? this.machines.give(String(data['machine'] ?? ''), data) : err(404, 'no machines')
    }
    const about = data['object'] as Record<string, unknown> | undefined
    if (about !== undefined && !askObjectProblem(about) && about['kind'] === 'task' && /^(flowie|hive:[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.test(String(about['level'] ?? ''))) {
      return this.boardRun(about, data['title'] ?? data['notes'])
    }
    const given = data['project']
    if (given !== undefined && given !== null && given !== '' && (typeof given !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(given))) {
      return err(400, "project must be a project's card id")
    }
    const project = typeof given === 'string' && given ? given : HERE.project
    if (project !== HERE.project) return err(404, `no project ${project} on this machine (local-projects.json)`, 'unknown-project')
    const obj = data['object'] as Record<string, unknown> | undefined
    if (obj !== undefined) {
      const problem = askObjectProblem(obj)
      if (problem) return err(400, problem)
    }
    if (data['slug'] === undefined && data['title'] === undefined) return err(400, "send a task's slug, or a title for a new task")
    if (data['slug'] === undefined && (typeof data['title'] !== 'string' || !data['title'].trim() || data['title'].length > 200)) {
      return err(400, 'title must be 1-200 characters')
    }
    if (to === 'session' && !this.live(project)) return err(409, `no live Claude Code session in ${project} now`, 'no-session')
    const route = to === 'auto' ? (this.live(project) ? 'session' : 'background') : String(to)
    const notes = [typeof data['notes'] === 'string' ? data['notes'].trim() : '', obj ? `About: ${String(obj['kind'])} “${String(obj['title'])}” (${String(obj['id'])})` : ''].filter(Boolean).join('\n\n')
    const answer = this.assign({ ...data, mode: route, ...(notes ? { notes } : {}) })
    if (answer.status !== 200) return answer
    const slug = (answer.json as { slug: string }).slug
    const item = this.items.find(i => i.slug === slug && i.project === project)
    return ok({ route, slug, project, item: item ? this.view(item) : null })
  }

  /**
   * POST /api/ai/request (app_area_ai.py → post_request): the mock Claude answers and acts the way the server applies
   * a run's `## Actions`. About a flowie or hive task, words with done, archive or move move it (to done, else the
   * archive); "give {name} a task to …" adds a task for that person, in the inbox of the hive whose meeting the agenda
   * item is from (never on the project board), of the task's own board, or of the project; words that start with
   * draft, write, plot, check, fix, run, make, do, work on or take hand the work to Claude in the project (the give
   * path: a project task as itself); anything else is answered. The thread keeps the answer and what was done.
   */
  private request(data: Record<string, unknown>): MockAnswer {
    const prompt = data['prompt']
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 20000) return err(400, 'prompt must be 1-20000 characters')
    const given = data['thread']
    if (given !== undefined && (typeof given !== 'string' || !THREAD_RE.test(given))) return err(400, 'thread must be a thread id (a-z, 0-9, -)')
    const bad = objectRefused(data['context'])
    if (bad) return bad
    const context = (data['context'] && typeof data['context'] === 'object' ? data['context'] : {}) as Record<string, unknown>
    const obj = context['object'] as Record<string, unknown> | undefined
    const level = String(obj?.['level'] ?? '')
    const words = prompt.replace(/\s+/g, ' ').trim()
    const onBoard = obj?.['kind'] === 'task' && /^(flowie|hive:[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.test(level)
    const card = onBoard ? this.fx().boards[level]?.cards.find(c => c.slug === obj['id']) : undefined
    if (onBoard && !card) return err(404, `no task ${String(obj['id'])} on ${level}`)
    const meeting = obj?.['kind'] === 'stop' && level.startsWith('hive:')
    if (meeting && !this.fx().boards[level]) return err(404, `no level '${level}' here`)
    const done: { action: string; ok: boolean; where?: string; why?: string }[] = []
    const person = /^(?:please\s+)?(?:give|ask)\s+@?([A-Za-z][\w-]*)\s+(?:a\s+)?task\s+(?:to\s+)?(.+)$/i.exec(words)
    if (card && /\b(done|archive|move)\b/i.test(words)) {
      const to = /\bdone\b/i.test(words) ? 'done' : 'archive'
      card.column = to
      card.folder = to
      this.emit({ type: 'board', level, changed: [card.slug], removed: [] })
      done.push({ action: `move ${to}`, ok: true })
    } else if (person) {
      const target = meeting || onBoard ? level : 'project'
      const cards = this.fx().boards[target]!.cards
      const title = `${person[2]!.charAt(0).toUpperCase()}${person[2]!.slice(1)}`.replace(/[.!]+$/, '').slice(0, 200)
      const owner = person[1]!.toLowerCase()
      const slug = slugOf(title, cards)
      cards.push({ slug, folder: 'inbox', column: 'inbox', title, owner, due: null, project: target === 'project' ? null : HERE.project, tags: [] })
      this.emit({ type: 'board', level: target, changed: [slug], removed: [] })
      done.push({ action: `add ${target} ${title} @${owner}`, ok: true, where: `${target.split(':')[0]}:${slug} in inbox${meeting ? ', linked to the meeting' : ''}` })
    } else if (/^(?:please\s+)?(?:draft|write|plot|check|fix|run|make|do|work on|take)\b/i.test(words)) {
      const own = obj?.['kind'] === 'task' && (!obj['level'] || obj['level'] === 'project')
      const title = own ? String(obj['title']) : words.slice(0, 200)
      const answer = this.give({
        ...(own ? { slug: obj['id'] } : { title }), ...(obj?.['project'] ? { project: obj['project'] } : {}), to: 'auto', notes: `Asked in the neuroflow app: ${words}`,
      })
      const result = answer.json as { route?: string; slug?: string; error?: string }
      done.push(answer.status === 200
        ? { action: `give ${title}`, ok: true, where: `project task ${result.slug}, ${result.route === 'session' ? 'to your Claude Code session' : 'queued in the background'}` }
        : { action: `give ${title}`, ok: false, why: result.error ?? 'refused' })
    }
    const said = done.length ? 'Done, as you asked.' : `From the project memory: ${words.slice(0, 60)} — the board and the sessions say the ICA run comes first.`
    const streamed = done.length ? `${said}\n\n## Actions\n${done.map(d => `- ${d.action}`).join('\n')}` : said
    const thread = (given as string | undefined) ?? this.threadId()
    const job = this.job(streamLines(streamed, '.neuroflow/tasks/active/ica-remaining.md'), thread)
    const report = done.map(d => `- ${d.action}: ${d.ok ? `done${d.where ? ` (${d.where})` : ''}` : `not done (${d.why ?? ''})`}`)
    const rows = this.threads.get(thread) ?? []
    rows.push({ at: new Date().toISOString(), role: 'user', text: prompt, via: 'background', job, kind: 'request', context: data['context'] })
    rows.push({ at: new Date().toISOString(), role: 'assistant', text: report.length ? `${said}\n\nDone in the app:\n${report.join('\n')}` : said, via: 'background', job, code: 0, kind: 'request' })
    this.threads.set(thread, rows)
    return ok({ job, thread, stream: `/api/jobs/${job}/stream` })
  }

  /** A board run (POST /api/ai/give about a flowie or hive task): the mock Claude archives the task, or marks it done
   *  when the words say so, and notes the request; the thread keeps what it did. */
  private boardRun(obj: Record<string, unknown>, words: unknown): MockAnswer {
    const level = String(obj['level'])
    const slug = String(obj['id'])
    const request = typeof words === 'string' ? words.replace(/\s+/g, ' ').trim() : ''
    if (!request) return err(400, 'say what Claude should do with the task (1-20000 characters)')
    const board = this.fx().boards[level]
    if (!board) return err(404, `no level '${level}' here`)
    const card = board.cards.find(c => c.slug === slug)
    if (!card) return err(404, `no task ${slug} on ${level}`)
    const to = /\bdone\b/i.test(request) ? 'done' : 'archive'
    const summary = `Moved “${card.title}” to ${to}, as asked.`
    const thread = this.threadId()
    const job = this.job(streamLines(`## Summary\n${summary}\n\n## Board actions\n- move ${to}\n`), thread)
    card.column = to
    card.folder = to
    this.emit({ type: 'board', level, changed: [slug], removed: [] })
    this.threads.set(thread, [
      { at: new Date().toISOString(), role: 'user', text: request, via: 'background', job, kind: 'board' },
      { at: new Date().toISOString(), role: 'assistant', text: `${summary}\n\nOn the board:\n- move ${to}: done`, via: 'background', job, code: 0, kind: 'board' },
    ])
    return ok({ route: 'board', job, stream: `/api/jobs/${job}/stream`, thread, slug, level, project: null, item: null })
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
      const open = this.items.find(i => i.slug === slug && i.project === HERE.project && OPEN.includes(i.state))
      if (open) return err(409, `${slug} is the agent's already (${open.state})`, 'queued')
      card = cards.find(c => c.slug === slug)
      if (!card) return err(409, `no task '${slug}' on this board`, `no task '${slug}' on this board`)
      from = ['active', 'review', 'done', 'archive'].includes(card.column) ? 'ready' : card.column
    } else {
      const title = data['title']
      if (typeof title !== 'string' || !title.trim()) return err(400, 'title must be 1-200 characters')
      const slug = slugOf(title, cards)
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
    this.items = this.items.filter(i => i.slug !== card!.slug || i.project !== HERE.project)
    const now = new Date().toISOString()
    const item: MockItem = {
      key: `a1f0c3e5b2d4:${card.slug}`, slug: card.slug, title: card.title, state: 'queued', mode: mode as 'session' | 'background', run: 1,
      branch: `agent/${card.slug}`, created: now, updated: now, from_column: from, project: HERE.project, project_name: HERE.name,
      limits: limits as AgentBlock['limits'], turns: 0, usd: 0,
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

  /** Starts queued background runs, up to `parallel` at a time, and none while the day's budget is spent. */
  private pump(): void {
    let busy = this.items.filter(i => i.state === 'running').length
    for (const item of this.items) {
      if (busy >= this.parallel || this.spend().held) break
      if (item.state !== 'queued' || item.mode !== 'background') continue
      busy++
      const card = this.projectCards().find(c => c.slug === item.slug)
      const run = item.run ?? 1
      const report = `Plotted the grand-average ERPs at Fz, Cz and Pz from the 0.1–40 Hz data (run ${run}).\n\n## Open questions\n- Which baseline window: −200 to 0 ms or −100 to 0 ms?`
      item.state = 'running'
      item.job = this.job(streamLines(report, 'derivatives/erp-ave.fif'))
      item.updated = new Date().toISOString()
      item.started = item.updated
      item.finished = null
      if (card) this.move(card, 'active')
      this.emit({ type: 'job', job: item.job, state: 'running', agent: item.slug, agent_state: 'running' })
      const finish = () => this.finish(item.slug, report)
      if (this.agentDelayMs <= 0) finish()
      else setTimeout(finish, this.agentDelayMs)
    }
  }

  /** The run is over: the card goes to review with the summary, the questions and the changed files. */
  finish(slug: string, report: string): void {
    const item = this.items.find(i => i.slug === slug && i.state === 'running')
    if (!item) return
    const card = item.project === HERE.project ? this.projectCards().find(c => c.slug === slug) : undefined
    const [summary, questions] = report.split('\n\n## Open questions\n')
    const now = new Date().toISOString()
    Object.assign(item, {
      state: 'review', summary, questions: (questions ?? '').split('\n').map(l => l.replace(/^- /, '')).filter(Boolean),
      files: [{ path: 'analysis/plot_erps.py', added: 3, removed: 0 }], status: 'done', updated: now, finished: now,
      outcome: 'review', reason: null, turns: 2, usd: 0.03,
    })
    this.spent += 0.03
    if (card) this.move(card, 'review')
    this.emit({ type: 'job', job: item.job, state: 'done', code: 0, agent: slug, agent_state: 'review' })
    this.pump()
  }

  private act(action: string, data: Record<string, unknown>): MockAnswer {
    const found = this.item(data['slug'], data['project'])
    if ('json' in found) return found
    const item = found
    const card = item.project === HERE.project ? this.projectCards().find(c => c.slug === item.slug) : undefined
    const need: Record<string, string[]> = {
      accept: ['review'], changes: ['review', 'blocked'], reject: ['review', 'waiting', 'blocked'],
      cancel: ['queued', 'running', 'waiting', 'sent', 'blocked'], retry: ['waiting', 'queued', 'blocked'],
    }
    if (!need[action]!.includes(item.state)) return err(409, `${item.slug} is not ${action === 'cancel' ? 'waiting or running' : 'waiting for review'}`, 'state')
    item.updated = new Date().toISOString()
    if (action === 'changes') {
      const comments = data['comments']
      if (typeof comments !== 'string' || !comments.trim()) return err(400, 'comments must be 1-4000 characters')
      item.run = (item.run ?? 1) + 1
      item.state = item.mode === 'session' ? 'sent' : 'queued'
      item.reason = null
      this.pump()
      return ok({ slug: item.slug, state: item.state, run: item.run })
    }
    if (action === 'retry') {
      if (item.state === 'blocked') item.run = (item.run ?? 1) + 1
      item.state = 'queued'
      item.reason = null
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
