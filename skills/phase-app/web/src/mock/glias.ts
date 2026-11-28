// The mock of the person's glias (skills/phase-app/scripts/app_area_glias.py): the same routes, shapes, rules and
// refusals, in memory, without git. The seed has `glia-nightly`, alive and working on lab-server with a second task in
// its inbox, and `glia-lit`, last seen two hours ago on hpc with a task waiting; each has a result of every outcome.
// GET /api/ai/centre adds their rows (mock/ai.ts). A send or a reply adds an inbox task, as a pushed file would.

import type { CentreItem, Outcome } from '../api/ai'
import type { Glia, GliaResult, GliaTask } from '../api/glias'
import type { ApiError } from '../api/types'
import { ASK_KINDS } from '../views/ai/ask-object'

export interface MockAnswer {
  status: number
  json: unknown
}

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9][a-z0-9-]{0,63}$/
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
// eslint-disable-next-line no-control-regex
const CONTROL_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f]/

type MockGlia = Omit<Glia, 'inbox' | 'queued' | 'needs_you' | 'done' | 'waiting'> & { tasks: GliaTask[]; results: GliaResult[] }

function err(status: number, error: string, finding?: string): MockAnswer {
  const body: ApiError = finding ? { error, finding } : { error }
  return { status, json: body }
}

function ok(json: unknown): MockAnswer {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

function slugOf(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'task'
}

export class GliasMock {
  glias: MockGlia[] = []

  constructor(private readonly emit: (event: Record<string, unknown>) => void, private readonly today: string) {
    this.seed()
  }

  private day(offset = 0): string {
    return new Date(Date.parse(`${this.today}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10)
  }

  private seed(): void {
    const d = (day: string) => day.replace(/-/g, '')
    const at = (h: string, day = this.today) => `${day}T${h}:00Z`
    const result = (day: string, hm: string, slug: string, title: string, outcome: Outcome, extra: Partial<GliaResult> = {}): GliaResult => {
      const id = `${d(day)}-${hm.replace(':', '')}00-${slug}`
      return {
        id, title, outcome, started: at(hm, day), finished: at(hm.replace(/:(\d)\d$/, ':$15'), day), turns: 11, usd: 0.38, project: null, branch: null,
        reply_to: null, summary: '', questions: [], followups: [], meeting: null, reason: null, replied: false, needs_you: false, ...extra,
      }
    }
    const results = (day: string, old: string, prefix: string): GliaResult[] => [
      result(day, '08:40', `${prefix}score-the-questionnaires`, 'Score the questionnaires', 'question', {
        project: 'oddball-eeg', branch: null, summary: 'Scored 24 of the 25 questionnaires; sub-11 stops at item 12.',
        questions: ['Keep sub-11, whose answers stop at item 12?'],
      }),
      result(day, '08:20', `${prefix}epoch-the-sleep-data`, 'Epoch the sleep data', 'blocked', {
        summary: 'Nothing ran.', reason: 'The raw nights are not on this machine.',
      }),
      result(old, '07:40', `${prefix}plot-the-erps`, 'Plot the ERPs at Pz', 'review', {
        project: 'oddball-eeg', summary: 'Plotted the P300 at Pz for every condition; the figure script is new.',
      }),
      result(old, '07:20', `${prefix}summarise-the-qc`, 'Summarise the week’s QC', 'meeting', {
        summary: 'Three recordings had more than 10 % bad epochs.', meeting: { item: 'update', note: 'QC: 3 recordings over 10 % bad epochs' },
      }),
      result(old, '07:00', `${prefix}check-the-montage`, 'Check the channel montage', 'followup', {
        project: 'oddball-eeg', summary: 'The montage matches the cap for all but two files.',
        followups: [{ title: 'Relabel the channels of sub-03' }, { title: 'Ask the lab about the 2025 cap' }],
      }),
    ]
    const nightly = results(this.today, this.today, '')
    for (const r of nightly) if (r.project) r.branch = `glia/${r.id}`
    const running = `${d(this.today)}-093000-check-the-montage`
    this.glias = [
      {
        name: 'glia-nightly', repo: 'ana/glia-nightly', description: 'Runs the nightly checks of the oddball study', cloned: true,
        fetched: at('09:59'), error: null, refreshing: false, alive: true, machine: 'lab-server', state: 'working',
        task: { id: running, title: 'Check the montage of last night’s recordings', started: at('09:31') },
        last_seen: at('09:59'), warning: null, version: '0.2.32',
        tasks: [
          { id: running, title: 'Check the montage of last night’s recordings', at: at('09:30'), from: 'ana', project: 'oddball-eeg', reply_to: null },
          { id: `${d(this.today)}-095000-recount-the-trials`, title: 'Recount the trials per condition', at: at('09:50'), from: 'ana', project: null, reply_to: null },
        ],
        results: nightly,
      },
      {
        name: 'glia-lit', repo: 'ana/glia-lit', description: 'Reads the new preprints every morning', cloned: true,
        fetched: at('09:59'), error: null, refreshing: false, alive: false, machine: 'hpc', state: 'idle', task: null,
        last_seen: at('07:55'), warning: null, version: '0.2.32',
        tasks: [{ id: `${d(this.today)}-080500-read-the-new-preprints`, title: 'Read the new preprints on spindles', at: at('08:05'), from: 'ana', project: null, reply_to: null }],
        results: results(this.day(-1), this.day(-9), 'lit-'),
      },
    ]
  }

  /** Now on the mock's day, so what changes stays in "today". */
  private now(): Date {
    return new Date(`${this.today}T${new Date().toISOString().slice(11)}`)
  }

  /** As the server: a question or a blocked task until answered, any other result for seven days. */
  private needs(g: MockGlia, r: GliaResult): boolean {
    const replied = g.tasks.some(t => t.reply_to === r.id) || g.results.some(x => x.reply_to === r.id)
    if (replied) return false
    if (r.outcome === 'question' || r.outcome === 'blocked') return true
    return Date.parse(`${this.today}T10:00:00Z`) - Date.parse(r.finished ?? '') < 7 * 86400000
  }

  /** GET /api/glias: one glia as the server shows it. */
  view(g: MockGlia): Glia {
    const { tasks, results, ...rest } = g
    const done = [...results].sort((a, b) => b.id.localeCompare(a.id)).map(r => {
      const replied = tasks.some(t => t.reply_to === r.id) || results.some(x => x.reply_to === r.id)
      return { ...r, replied, needs_you: this.needs(g, r) }
    })
    return { ...rest, inbox: tasks.length, queued: tasks, needs_you: done.filter(r => r.needs_you).length, done: done.slice(0, 20), waiting: done.filter(r => r.needs_you) }
  }

  /** The command centre's rows: the running task, the inbox (waiting while the glia is not alive), what needs you. */
  centreItems(): CentreItem[] {
    const out: CentreItem[] = []
    for (const g of this.glias) {
      const v = this.view(g)
      const base = { glia: g.name, glia_machine: g.machine, mode: 'background' as const, usd: 0, turns: 0, limits: [], log_tail: [], files: [] }
      const running = v.alive && v.state === 'working' && v.task ? v.task.id : null
      for (const t of v.queued) {
        out.push({
          ...base, key: `glia/${g.name}/${t.id}`, slug: t.id, title: t.title, project: t.project, project_name: t.project, created: t.at ?? undefined, updated: t.at ?? undefined,
          ...(t.id === running ? { state: 'running' as const, started: v.task!.started }
            : v.alive ? { state: 'queued' as const }
              : { state: 'waiting' as const, reason: `glia ${g.name} is not running (${v.last_seen ? 'no heartbeat for over 3 minutes' : 'no heartbeat yet'})` }),
        })
      }
      for (const r of v.waiting) {
        out.push({
          ...base, key: `glia/${g.name}/${r.id}`, slug: r.id, title: r.title, state: r.outcome === 'blocked' ? 'blocked' : 'review', outcome: r.outcome,
          project: r.project, project_name: r.project, branch: r.branch ?? undefined, summary: r.summary, questions: r.questions,
          followups: r.followups.map(f => ({ slug: '', title: f.title })), meeting: r.meeting, reason: r.reason, started: r.started,
          finished: r.finished, updated: r.finished ?? undefined, turns: r.turns, usd: r.usd,
        })
      }
    }
    return out
  }

  private find(name: string): MockGlia | MockAnswer {
    if (!NAME_RE.test(name)) return err(400, 'the glia’s name is a-z, 0-9 and -, at most 40 characters')
    return this.glias.find(g => g.name === name) ?? err(404, `no glia ${name} in glias: of ~/.neuroflow/user.yaml`, 'unknown-glia')
  }

  handle(method: string, path: string, data: Record<string, unknown>, screen: boolean): MockAnswer | null {
    if (path !== '/api/glias' && !path.startsWith('/api/glias/')) return null
    if (screen) return err(403, 'not on a shared screen')
    if (method === 'GET' && path === '/api/glias') {
      return ok({ glias: this.glias.map(g => this.view(g)), ignored: [], every: 30, alive_within: 180, offline: false })
    }
    const match = /^\/api\/glias\/([^/]{1,120})\/(send|reply)$/.exec(path)
    if (method !== 'POST' || !match) return err(404, `no route ${path}`)
    let name = match[1]!
    try {
      name = decodeURIComponent(name)
    } catch {
      return err(400, 'the glia’s name is a-z, 0-9 and -, at most 40 characters')
    }
    const found = this.find(name)
    if ('json' in found) return found
    return match[2] === 'send' ? this.send(found, data) : this.reply(found, data)
  }

  /** POST /api/glias/{name}/send {title, body?, project?, object?, reply_to?}. */
  send(g: MockGlia, data: Record<string, unknown>): MockAnswer {
    const title = data['title']
    if (typeof title !== 'string' || !title.trim() || title.length > 200 || CONTROL.test(title)) return err(400, 'title must be one line of 1-200 characters')
    const body = data['body']
    if (body !== undefined && body !== null && (typeof body !== 'string' || body.length > 20000 || CONTROL_TEXT.test(body))) return err(400, 'body must be 0-20000 characters of text')
    const project = data['project']
    if (project !== undefined && project !== null && project !== '' && (typeof project !== 'string' || !PROJECT_RE.test(project))) return err(400, 'project must be a project’s card id')
    const replyTo = data['reply_to']
    if (replyTo !== undefined && replyTo !== null && (typeof replyTo !== 'string' || !ID_RE.test(replyTo))) return err(400, 'reply_to must be a task id: YYYYMMDD-HHMMSS-slug')
    const obj = data['object']
    if (obj !== undefined && obj !== null) {
      const o = obj as Record<string, unknown>
      if (typeof obj !== 'object' || Object.keys(o).some(k => !['kind', 'id', 'level', 'project', 'title'].includes(k))) return err(400, 'object is {kind, id, level?, project?, title}')
      if (!(ASK_KINDS as readonly string[]).includes(String(o['kind']))) return err(400, `object kind is one of ${ASK_KINDS.join(', ')}`)
      for (const [key, need] of [['id', true], ['title', true], ['level', false], ['project', false]] as const) {
        const v = o[key]
        if (v === undefined && !need) continue
        if (typeof v !== 'string' || !v.trim() || v.length > 200 || CONTROL.test(v)) return err(400, `object ${key} must be one line of 1-200 characters`)
      }
    }
    return ok(this.add(g, title.replace(/\s+/g, ' ').trim(), typeof project === 'string' && project ? project : null, typeof replyTo === 'string' ? replyTo : null))
  }

  /** POST /api/glias/{name}/reply {id, text}: a task with reply_to, in the result's project. */
  reply(g: MockGlia, data: Record<string, unknown>): MockAnswer {
    const id = data['id']
    if (typeof id !== 'string' || !ID_RE.test(id)) return err(400, 'id must be a task id: YYYYMMDD-HHMMSS-slug')
    const text = data['text']
    if (typeof text !== 'string' || !text.trim() || text.length > 8000 || CONTROL_TEXT.test(text)) return err(400, 'text must be 1-8000 characters of text')
    const result = g.results.find(r => r.id === id)
    if (!result) return err(404, `${g.name} has no result ${id}`, 'unknown-result')
    return ok(this.add(g, `Re: ${result.title}`.slice(0, 200), result.project, id))
  }

  private add(g: MockGlia, title: string, project: string | null, replyTo: string | null) {
    const now = this.now()
    const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
    const base = `${stamp}-${slugOf(title)}`
    let id = base
    for (let n = 2; g.tasks.some(t => t.id === id) || g.results.some(r => r.id === id); n++) id = `${base}-${n}`
    const at = `${now.toISOString().slice(0, 19)}Z`
    const task: GliaTask = { id, title, at, from: 'ana', project, reply_to: replyTo }
    g.tasks.push(task)
    this.emit({ type: 'glias', glia: g.name })
    return { name: g.name, id, pushed: true, task: { id, title, at, project, reply_to: replyTo } }
  }
}
