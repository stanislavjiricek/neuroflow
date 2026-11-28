// The mock of the other machines (skills/phase-app/scripts/app_area_machines.py): the same routes, shapes and
// refusals, in memory, without ssh. The seed has `lab-server`, reachable, with the window's project and a second one,
// Claude running on one task and one waiting for review there; and `hpc`, unreachable (the VPN), with what it held
// when it was last seen. GET /api/ai/centre adds the reachable machines' items (mock/ai.ts).

import type { CentreItem } from '../api/ai'
import type { Machine, MachineProject } from '../api/machines'
import type { ApiError } from '../api/types'

export interface MockAnswer {
  status: number
  json: unknown
}

const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/
const ACTIONS = ['accept', 'changes', 'reject', 'cancel', 'retry']
const OPEN = ['queued', 'running', 'waiting', 'sent', 'review', 'blocked']
const LIMITS = [{ metric: 'turns', max: 40, per: 'run' }, { metric: 'minutes', max: 30, per: 'run' }]

type Item = CentreItem & { via?: string }
type MockMachine = Omit<Machine, 'running' | 'needs' | 'queued' | 'projects'> & {
  projects: Omit<MachineProject, 'running' | 'needs' | 'queued'>[]
  queue: Item[]
}

function err(status: number, error: string, finding?: string): MockAnswer {
  const body: ApiError = finding ? { error, finding } : { error }
  return { status, json: body }
}

function ok(json: unknown): MockAnswer {
  return { status: 200, json: JSON.parse(JSON.stringify(json)) as unknown }
}

function counts(queue: Item[], project?: string) {
  const rows = queue.filter(i => project === undefined || i.project === project)
  return {
    running: rows.filter(i => i.state === 'running').length,
    needs: rows.filter(i => i.state === 'review' || i.state === 'blocked').length,
    queued: rows.filter(i => ['queued', 'waiting', 'sent'].includes(i.state)).length,
  }
}

function slugify(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'task'
}

export class MachinesMock {
  machines: MockMachine[] = []

  constructor(private readonly emit: (event: Record<string, unknown>) => void, private readonly today: string) {
    this.seed()
  }

  private seed(): void {
    const at = (h: string, day = this.today) => `${day}T${h}:00Z`
    const yesterday = new Date(Date.parse(`${this.today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10)
    const item = (slug: string, title: string, project: string, name: string, extra: Partial<Item>): Item => ({
      key: `lab-server/c4d2e8a1f9b0:${slug}`, slug, title, project, project_name: name, state: 'queued', mode: 'background',
      via: 'machine', run: 1, branch: `agent/${slug}`, created: at('07:30'), updated: at('09:40'), machine: 'lab-server',
      usd: 0, turns: 0, limits: LIMITS, log_tail: [], ...extra,
    })
    this.machines = [
      {
        label: 'lab-server', ssh: 'labsrv', state: 'ok', why: null, checked: at('09:59'), last_seen: at('09:59'),
        version: '0.2.32', host: 'lab-pc', agent_remote: true, claude: true, spent_today: 0.83, budget_today: 5, probing: false,
        projects: [
          { project: 'oddball-eeg', name: 'oddball-eeg', phase: 'data-analyze', branch: 'main', ahead: 0, behind: 2, dirty: false, tasks_open: 7 },
          { project: 'sleep-spindles', name: 'Sleep Spindles', phase: 'data-preprocess', branch: 'main', ahead: 1, behind: 0, dirty: true, tasks_open: 3 },
        ],
        queue: [
          item('ica-all-nights', 'Run ICA on all nights', 'sleep-spindles', 'Sleep Spindles', {
            state: 'running', started: at('09:20'), turns: 9, usd: 0.31,
            log_tail: ['Read derivatives/nights/night-03.fif', 'Bash python scripts/ica.py --night 3'],
          }),
          item('epoch-oddball', 'Epoch the oddball blocks', 'oddball-eeg', 'oddball-eeg', {
            state: 'review', outcome: 'review', status: 'done', started: at('08:00'), finished: at('08:44'), turns: 14, usd: 0.52,
            summary: 'Epoched all 24 participants from −200 to 800 ms around each tone; 3.1 % of the epochs rejected.',
            questions: ['Keep sub-11, whose rejection rate is 22 %?'],
            files: [{ path: 'analysis/epoch_blocks.py', added: 61, removed: 0 }],
          }),
        ],
      },
      {
        label: 'hpc', ssh: 'hpc1', state: 'unreachable',
        why: 'no connection — VPN? (ssh: connect to host hpc1 port 22: Connection timed out)', checked: at('09:59'),
        last_seen: at('18:20', yesterday), version: '0.2.31', host: 'hpc-login', agent_remote: true, claude: true,
        spent_today: 0, budget_today: null, probing: false,
        projects: [{ project: 'sleep-spindles', name: 'Sleep Spindles', phase: 'data-preprocess', branch: 'main', ahead: 0, behind: 0, dirty: false, tasks_open: 3 }],
        queue: [],
      },
    ]
  }

  /** Now, on the mock's day (the fixtures' today), so what changes stays in "today". */
  private now(): string {
    return `${this.today}T${new Date().toISOString().slice(11)}`
  }

  /** GET /api/machines: each machine as the server shows it. */
  view(m: MockMachine): Machine {
    const { queue, ...rest } = m
    const live = m.state === 'ok' ? queue : []
    return { ...rest, projects: m.projects.map(p => ({ ...p, ...counts(live, p.project) })), ...counts(live) }
  }

  /** The command centre's rows of every reachable machine. */
  centreItems(): Item[] {
    return this.machines.filter(m => m.state === 'ok').flatMap(m => m.queue.filter(i => OPEN.includes(i.state) || (i.updated ?? '').startsWith(this.today)))
  }

  private find(label: string): MockMachine | MockAnswer {
    if (!LABEL_RE.test(label)) return err(400, 'machine must be a machine’s label from machines: in ~/.neuroflow/user.yaml')
    return this.machines.find(m => m.label === label) ?? err(404, `no machine ${label} in machines: of ~/.neuroflow/user.yaml`, 'unknown-machine')
  }

  private reachable(m: MockMachine): MockAnswer | null {
    if (m.state === 'ok') return null
    return err(m.state === 'unreachable' ? 503 : 502, `${m.label} is unreachable: ${m.why ?? ''}`, m.state)
  }

  handle(method: string, path: string, data: Record<string, unknown>, screen: boolean): MockAnswer | null {
    if (path !== '/api/machines' && !path.startsWith('/api/machines/')) return null
    if (screen) return err(403, 'not on a shared screen')
    if (method === 'GET' && path === '/api/machines') return ok({ machines: this.machines.map(m => this.view(m)), ignored: [], every: 60 })
    if (method === 'POST' && path === '/api/machines/check') {
      const label = data['label']
      const targets = label === undefined || label === null ? this.machines : [this.find(String(label))]
      const bad = targets.find(t => 'json' in t) as MockAnswer | undefined
      if (bad) return bad
      for (const m of targets as MockMachine[]) {
        m.checked = new Date().toISOString()
        this.emit({ type: 'machines', machine: m.label, state: m.state })
      }
      return ok({ checking: (targets as MockMachine[]).map(m => m.label) })
    }
    const match = /^\/api\/machines\/([^/]+)\/(give|act)$/.exec(path)
    if (method !== 'POST' || !match) return err(404, `no route ${path}`)
    return match[2] === 'give' ? this.give(match[1]!, data) : this.act(match[1]!, data)
  }

  /** POST /api/machines/{label}/give (and POST /api/ai/give with to: machine). */
  give(label: string, data: Record<string, unknown>): MockAnswer {
    const found = this.find(label)
    if ('json' in found) return found
    const project = data['project']
    if (typeof project !== 'string' || !PROJECT_RE.test(project)) return err(400, 'project must be the project’s card id on that machine')
    const slug = data['slug']
    const title = data['title']
    if (slug !== undefined && (typeof slug !== 'string' || !SLUG_RE.test(slug))) return err(400, 'slug must be a task slug (a-z, 0-9, -)')
    if (slug === undefined && (typeof title !== 'string' || !title.trim() || title.length > 200)) return err(400, 'send a task’s slug, or a title for a new task')
    const down = this.reachable(found)
    if (down) return down
    if (!found.agent_remote) return err(409, `${label}: agent_remote is not on in this machine’s ~/.neuroflow/user.yaml`, 'remote')
    const where = found.projects.find(p => p.project === project)
    if (!where) return err(409, `${label}: no project ${project} on this machine (local-projects.json)`, 'remote')
    const s = typeof slug === 'string' ? slug : slugify(String(title))
    if (found.queue.some(i => i.slug === s && i.project === project && OPEN.includes(i.state))) return err(409, `${label}: ${s} is the agent's already`, 'remote')
    const now = this.now()
    const item: Item = {
      key: `${label}/c4d2e8a1f9b0:${s}`, slug: s, title: typeof title === 'string' ? title.trim() : s.replace(/-/g, ' '), project,
      project_name: where.name, state: 'queued', mode: 'background', via: 'machine', run: 1, branch: `agent/${s}`, created: now,
      updated: now, machine: label, usd: 0, turns: 0, limits: LIMITS, log_tail: [],
    }
    found.queue.push(item)
    this.emit({ type: 'machines', machine: label, state: found.state })
    return ok({ route: 'machine', machine: label, slug: s, project, item })
  }

  /** POST /api/machines/{label}/act {project, slug, action, comments?}. */
  act(label: string, data: Record<string, unknown>): MockAnswer {
    const found = this.find(label)
    if ('json' in found) return found
    const action = String(data['action'] ?? '')
    if (!ACTIONS.includes(action)) return err(400, `action is one of ${ACTIONS.join(', ')}`)
    const project = data['project']
    const slug = data['slug']
    if (typeof project !== 'string' || !PROJECT_RE.test(project)) return err(400, 'project must be the project’s card id on that machine')
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return err(400, 'slug must be a task slug (a-z, 0-9, -)')
    const comments = data['comments']
    if (action === 'changes' && (typeof comments !== 'string' || !comments.trim())) return err(400, 'comments must be 1-4000 characters of text')
    const down = this.reachable(found)
    if (down) return down
    if (!found.agent_remote) return err(409, `${label}: agent_remote is not on in this machine’s ~/.neuroflow/user.yaml`, 'remote')
    const item = found.queue.find(i => i.slug === slug && i.project === project)
    if (!item) return err(409, `${label}: ${slug} is not in the agent's queue here`, 'remote')
    const need: Record<string, string[]> = {
      accept: ['review'], changes: ['review', 'blocked'], reject: ['review', 'waiting', 'blocked'],
      cancel: ['queued', 'running', 'waiting', 'sent', 'blocked'], retry: ['waiting', 'queued', 'blocked'],
    }
    if (!need[action]!.includes(item.state)) return err(409, `${label}: ${slug} is not ${action === 'cancel' ? 'waiting or running' : 'waiting for review'}`, 'remote')
    const next: Record<string, CentreItem['state']> = { accept: 'accepted', changes: 'queued', reject: 'rejected', cancel: 'cancelled', retry: 'queued' }
    item.state = next[action]!
    item.updated = this.now()
    if (action === 'changes') item.run = (item.run ?? 1) + 1
    this.emit({ type: 'machines', machine: label, state: found.state })
    return ok({ machine: label, slug, state: item.state, merged_into: action === 'accept' ? 'main' : null })
  }
}
