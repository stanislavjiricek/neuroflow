// The AI area's state and writes: the Claude panel, the assign dialog, the streams of running jobs, and
// every POST of /api/ai/*. A request goes to a background `claude -p` run that answers (streamed in) and does what
// the request asks through the app's own writes, or to the live Claude Code session through the bridge (the person
// starts it there). Nothing here pushes: an agent's work stays on its branch until the person accepts it.

import { signal } from '@preact/signals'
import { apiUrl, describeError, postJson } from '../../api/client'
import { aiApi, type AgentItem, type AssignResult, type GiveResult, type JobStart, type SessionAsk } from '../../api/ai'
import { MACHINES } from '../../api/machines'
import { api, boardUrl } from '../../store/data'
import { invalidate, query } from '../../store/query'
import { toast } from '../../store/toasts'
import type { Board } from '../../api/types'
import { blockFrom, routeText, type AssignForm } from './ai-model'
import type { AskObject } from './ask-object'

// ── the Claude panel ──────────────────────────────────────────────────────────────────────────
export interface AskState {
  /** the thread the panel shows; null for a new request */
  thread: string | null
  context: Record<string, string>
  /** the one object the request is about (Claude on any object), sent as `context.object` */
  object?: AskObject
  /** a request to put in the field (a suggestion), never sent on its own */
  draft?: string
}

export const askOpen = signal<AskState | null>(null)

// ── job streams ───────────────────────────────────────────────────────────────────────────────
/** Lines of each job this window watches, as they arrive; `done` once the stream ended. */
export const jobs = signal<Record<string, { rows: Record<string, unknown>[]; done: boolean; code?: number | null }>>({})

const watching = new Map<string, EventSource>()

/** Follows /api/jobs/{id}/stream (server-sent events: `line` per row, then `end`). */
export function watchJob(job: string, stream = `/api/jobs/${job}/stream`, onEnd?: () => void): void {
  if (watching.has(job) || typeof EventSource === 'undefined') return
  const source = new EventSource(apiUrl(stream))
  watching.set(job, source)
  const put = (rows: Record<string, unknown>[], done: boolean, code?: number | null) => {
    const before = jobs.value[job]
    jobs.value = { ...jobs.value, [job]: { rows: [...(before?.rows ?? []), ...rows], done, code } }
  }
  put([], false)
  source.addEventListener('line', e => {
    try {
      put([JSON.parse((e as MessageEvent).data as string) as Record<string, unknown>], false)
    } catch {
      // a line the app does not understand adds nothing
    }
  })
  source.addEventListener('end', e => {
    let code: number | null = null
    try {
      code = (JSON.parse((e as MessageEvent).data as string) as { code?: number | null }).code ?? null
    } catch {
      // the end without a body still ends
    }
    put([], true, code)
    source.close()
    watching.delete(job)
    onEnd?.()
  })
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) {
      watching.delete(job)
      put([], true, jobs.value[job]?.code ?? null)
    }
  }
}

// ── requests ──────────────────────────────────────────────────────────────────────────────────
function threadsChanged(thread?: string | null): void {
  aiApi.threads().invalidate()
  if (thread) aiApi.thread(thread).invalidate()
}

/** The panel's one request (POST /api/ai/request): a background run answers (streamed into the panel) and, when the
 *  request asks for it, the app changes the task it is about, makes a task or hands work to Claude in the project;
 *  the thread keeps the answer and what was done. */
export async function sendRequest(prompt: string, context: Record<string, unknown>, thread: string | null): Promise<JobStart | null> {
  try {
    const result = await postJson<JobStart>('/api/ai/request', { prompt, context, ...(thread ? { thread } : {}) })
    threadsChanged(result.thread)
    watchJob(result.job, result.stream, () => {
      threadsChanged(result.thread)
      agentChanged()
    })
    return result
  } catch (error) {
    toast(`Could not send it to Claude: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

/** The live Claude Code session: the bridge offers `/neuroflow:app --ask {thread}` there. */
export async function askSession(prompt: string, context: Record<string, unknown>, thread: string | null): Promise<SessionAsk | null> {
  try {
    const result = await postJson<SessionAsk>('/api/ai/session', { prompt, context, ...(thread ? { thread } : {}) })
    threadsChanged(result.thread)
    toast('Sent to Claude Code: start it there; the answer comes back to this thread')
    return result
  } catch (error) {
    toast(`Could not send the question: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

/** "Fix this": a finding or a conflict, handed to the live session in one click. */
export async function fixThis(finding: { kind: string; text: string; files?: string[]; level?: string }): Promise<boolean> {
  try {
    const result = await postJson<SessionAsk>('/api/ai/fix', finding)
    threadsChanged(result.thread)
    toast('Sent to Claude Code: start the fix there', { action: { label: 'Open the thread', run: () => (askOpen.value = { thread: result.thread, context: {} }) } })
    return true
  } catch (error) {
    toast(`Could not hand it over: ${describeError(error)}`, { kind: 'error', action: { label: 'Retry', run: () => void fixThis(finding) } })
    return false
  }
}

export async function draftHealth(): Promise<void> {
  try {
    const result = await postJson<JobStart>('/api/ai/health-draft', {})
    threadsChanged(result.thread)
    watchJob(result.job, result.stream, () => threadsChanged(result.thread))
    askOpen.value = { thread: result.thread, context: {} }
  } catch (error) {
    toast(`Could not draft the update: ${describeError(error)}`, { kind: 'error' })
  }
}

export async function suggestTriage(items: { id: string; kind: string; title: string; detail?: string; due?: string | null; level?: string }[]): Promise<void> {
  try {
    const result = await postJson<JobStart>('/api/ai/triage', { items: items.slice(0, 100).map(i => ({ ...i, due: i.due ?? undefined })) })
    aiApi.triage().invalidate()
    watchJob(result.job, result.stream, () => aiApi.triage().invalidate())
  } catch (error) {
    toast(`Could not ask for suggestions: ${describeError(error)}`, { kind: 'error' })
  }
}

// ── the agent ─────────────────────────────────────────────────────────────────────────────────
/** The assign dialog: a card to give to Claude (slug), or a new task (title). */
export const assignOpen = signal<{ slug?: string; title?: string; notes?: string; form?: AssignForm } | null>(null)

function agentChanged(): void {
  aiApi.agent().invalidate()
  aiApi.centre().invalidate()
  query<Board>(boardUrl('project')).invalidate()
  api.home().invalidate(false)
  invalidate(MACHINES)
}

/** The card menu's give (right click, the context-menu key or Shift F10 on a project card). */
export const giveMenuOpen = signal<{ slug: string; title: string } | null>(null)

/**
 * Gives a task to Claude through POST /api/ai/give: `auto` goes to the project's live Claude Code session when there is
 * one, else to the background; `session` and `background` choose. A form adds the block (tools, limits, data).
 */
export async function give(
  target: { slug?: string; title?: string; notes?: string; project?: string | null },
  to: 'auto' | 'session' | 'background',
  form?: AssignForm,
): Promise<GiveResult | null> {
  try {
    const block = form ? blockFrom(form) : null
    const body: Record<string, unknown> = { ...target, to }
    if (!body['project']) delete body['project']
    if (!body['notes']) delete body['notes']
    if (block) Object.assign(body, { tools: block.tools, limits: block.limits, data: block.data })
    const result = await postJson<GiveResult>('/api/ai/give', body)
    agentChanged()
    const name = result.item?.project_name ?? api.context().data.value?.project?.name ?? null
    toast(`Given to Claude: ${routeText(result.route, name, result.machine ?? result.item?.machine)}${result.route === 'session' ? ` — start /neuroflow:tasks --agent ${result.slug} there` : ''}`)
    return result
  } catch (error) {
    toast(`Could not give it to Claude: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

/** The machine's budget for the agent's background runs, USD a day (null: none). */
export async function setBudget(usd: number | null): Promise<void> {
  try {
    await postJson('/api/ai/agent/settings', { agent_budget_usd_day: usd && usd > 0 ? usd : null })
    aiApi.centre().invalidate()
    aiApi.agent().invalidate()
  } catch (error) {
    toast(`Could not change the budget: ${describeError(error)}`, { kind: 'error' })
  }
}

export async function assign(target: { slug?: string; title?: string; notes?: string; due?: string | null; tags?: string[] }, form: AssignForm): Promise<AssignResult | null> {
  try {
    const body = { ...target, ...blockFrom(form) }
    if (!body.due) delete body.due
    if (!body.tags?.length) delete body.tags
    const result = await postJson<AssignResult>('/api/ai/agent/assign', body)
    agentChanged()
    toast(result.mode === 'session'
      ? `Given to Claude: start /neuroflow:tasks --agent ${result.slug} in Claude Code`
      : `Given to Claude: ${result.state === 'running' ? 'working on it now' : 'queued'}`)
    return result
  } catch (error) {
    toast(`Could not give it to Claude: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

async function agentAction(action: 'accept' | 'changes' | 'reject' | 'cancel' | 'retry', item: Pick<AgentItem, 'slug' | 'title' | 'project' | 'machine'>, extra: Record<string, unknown> = {}): Promise<boolean> {
  try {
    // an item of another project on this machine names its project (a card id); the window's own needs none. An item
    // of another machine goes there over ssh (app.py machine act), named by its project on that machine.
    const result = item.machine
      ? await postJson<{ state: string; merged_into?: string | null }>(`/api/machines/${encodeURIComponent(item.machine)}/act`, { project: item.project, slug: item.slug, action, ...extra })
      : await postJson<{ state: string; merged_into?: string | null }>(`/api/ai/agent/${action}`, { slug: item.slug, ...(item.project ? { project: item.project } : {}), ...extra })
    agentChanged()
    invalidate('/api/ai/agent/')
    const on = item.machine ? ` on ${item.machine}` : ''
    const said: Record<string, string> = {
      accept: result.merged_into === null
        ? `Accepted “${item.title}”: it changed no file, so nothing was merged${on}`
        : `Accepted “${item.title}”: merged into ${result.merged_into ?? 'your branch'}${on}`,
      changes: `Asked for changes to “${item.title}”: Claude runs again`,
      reject: `Rejected “${item.title}”: the branch is gone and the task is yours again`,
      cancel: `Took “${item.title}” back from Claude`,
      retry: `“${item.title}” waits for Claude again`,
    }
    toast(said[action]! + (action === 'accept' ? '' : on))
    return true
  } catch (error) {
    toast(`Could not ${action === 'changes' ? 'ask for changes' : action}: ${describeError(error)}`, { kind: 'error' })
    return false
  }
}

export const accept = (item: AgentItem) => agentAction('accept', item)

/** "Mark done" or "Archive" on a flowie or hive task in the Claude panel: the board's own move, no Claude run. */
export async function moveObject(level: string, slug: string, to: 'done' | 'archive', title: string): Promise<boolean> {
  try {
    await postJson('/api/tasks/move', { level, slug, to })
    query<Board>(boardUrl(level)).invalidate()
    api.sync().invalidate()
    api.home().invalidate()
    toast(`Moved “${title}” to ${to}`)
    return true
  } catch (error) {
    toast(`Could not move “${title}”: ${describeError(error)}`, { kind: 'error' })
    return false
  }
}
export const askChanges = (item: AgentItem, comments: string) => agentAction('changes', item, { comments })

/** "Give to Claude on {machine}": the task goes to the agent of that machine (POST /api/machines/{label}/give), which
 *  runs it next to the data there, under that machine's own consent and limits. */
export async function giveRemote(machine: string, target: { project: string; slug?: string; title?: string; notes?: string }): Promise<GiveResult | null> {
  try {
    const body: Record<string, unknown> = { ...target }
    if (!body['notes']) delete body['notes']
    const result = await postJson<GiveResult>(`/api/machines/${encodeURIComponent(machine)}/give`, body)
    agentChanged()
    toast(`Given to Claude: ${routeText('machine', null, machine)}`)
    return result
  } catch (error) {
    toast(`Could not give it to Claude on ${machine}: ${describeError(error)}`, { kind: 'error' })
    return null
  }
}

/** Probe the other machines now (the answer comes as a `machines` event). */
export async function checkMachines(label?: string): Promise<void> {
  try {
    await postJson('/api/machines/check', label ? { label } : {})
    invalidate(MACHINES)
  } catch (error) {
    toast(`Could not check: ${describeError(error)}`, { kind: 'error' })
  }
}

export const reject = (item: AgentItem) => agentAction('reject', item)
export const cancelAgent = (item: AgentItem) => agentAction('cancel', item)
export const retryAgent = (item: AgentItem) => agentAction('retry', item)

export async function setParallel(parallel: number): Promise<void> {
  try {
    await postJson('/api/ai/agent/settings', { parallel })
    aiApi.agent().invalidate()
    aiApi.centre().invalidate()
  } catch (error) {
    toast(`Could not change it: ${describeError(error)}`, { kind: 'error' })
  }
}

/** The queue entry of a project task, if the agent has it. */
export function agentItem(slug: string): AgentItem | undefined {
  return aiApi.agent().data.value?.items.find(i => i.slug === slug)
}
