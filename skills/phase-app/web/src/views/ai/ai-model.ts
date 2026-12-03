// The AI area's pure pieces (tested): the agent's states as a glyph and a word, the block an assign
// form makes, the text of a streamed `claude -p` line, the context a request carries, what the Claude panel
// says it does, and how a triage suggestion reads.

import type { AgentBlock, AgentItem, AgentLimit, AgentState, CentreItem, GiveResult, Outcome, TriageAction } from '../../api/ai'
import type { GlyphName } from '../../design/Glyph'
import { boardObject, type AskObject } from './ask-object'

export const AGENT = 'agent'

/** Every state has a glyph and a word (neuroflow-develop → Visual style: never colour alone). */
export const STATE: Record<AgentState, { glyph: GlyphName; word: string }> = {
  queued: { glyph: 'not-started', word: 'queued' },
  sent: { glyph: 'next', word: 'sent to Claude Code' },
  running: { glyph: 'current', word: 'working' },
  waiting: { glyph: 'warn', word: 'waiting' },
  review: { glyph: 'soon', word: 'ready for review' },
  blocked: { glyph: 'warn', word: 'blocked' },
  accepted: { glyph: 'visited', word: 'accepted' },
  rejected: { glyph: 'none', word: 'rejected' },
  cancelled: { glyph: 'none', word: 'cancelled' },
}

export const OPEN: AgentState[] = ['queued', 'sent', 'running', 'waiting', 'review', 'blocked']

/** The queue as the person reads it: what needs them first (review, waiting), then running, then the rest. */
export function queueOrder(items: AgentItem[]): AgentItem[] {
  const rank: Record<string, number> = { review: 0, blocked: 0, waiting: 1, running: 2, sent: 3, queued: 4 }
  return items
    .filter(i => OPEN.includes(i.state))
    .map((item, at) => ({ item, at }))
    .sort((a, b) => (rank[a.item.state] ?? 9) - (rank[b.item.state] ?? 9) || a.at - b.at)
    .map(x => x.item)
}

export interface AssignForm {
  mode: 'background' | 'session'
  /** Edit and Write besides reading */
  edits: boolean
  /** an optional Bash pattern, e.g. `python scripts/qc/*` */
  bash: string
  turns: number
  minutes: number
  /** 0: no cost limit */
  usd: number
  data: AgentBlock['data']
}

export const DEFAULT_FORM: AssignForm = { mode: 'background', edits: true, bash: '', turns: 40, minutes: 30, usd: 0, data: 'none' }

/** The `agent:` block an assign form sends (tasks.py checks it again: a bare Bash or a git push never passes). */
export function blockFrom(form: AssignForm): Omit<AgentBlock, 'tools'> & { tools: string[] } {
  const tools = ['Read', 'Glob', 'Grep', ...(form.edits ? ['Edit', 'Write'] : [])]
  const bash = form.bash.trim().replace(/^Bash\((.*)\)$/, '$1')
  if (bash) tools.push(`Bash(${bash})`)
  const limits: AgentBlock['limits'] = []
  if (form.turns > 0) limits.push({ metric: 'turns', max: Math.round(form.turns), per: 'run' })
  if (form.minutes > 0) limits.push({ metric: 'minutes', max: Math.round(form.minutes), per: 'run' })
  if (form.usd > 0) limits.push({ metric: 'usd', max: Math.round(form.usd * 100) / 100, per: 'run' })
  return { mode: form.mode, tools, limits, data: form.data }
}

/** The form a task's block fills in again (Ask for changes keeps what was chosen). */
export function formFrom(block: AgentBlock | undefined): AssignForm {
  if (!block) return { ...DEFAULT_FORM }
  const max = (metric: string) => block.limits.find(l => l.metric === metric && l.per === 'run')?.max ?? 0
  const bash = block.tools.find(t => t.startsWith('Bash('))
  return {
    mode: block.mode, edits: block.tools.includes('Edit') || block.tools.includes('Write'),
    bash: bash ? bash.slice(5, -1) : '', turns: max('turns'), minutes: max('minutes'), usd: max('usd'), data: block.data,
  }
}

/** The words a streamed `claude -p --output-format stream-json` line adds to the answer ('' for none). */
export function textOfLine(row: Record<string, unknown>): string {
  if (row['type'] === 'assistant') {
    const message = row['message'] as { content?: unknown } | undefined
    const content = Array.isArray(message?.content) ? message.content : []
    return content
      .map(part => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : ''))
      .filter(Boolean)
      .join('\n')
  }
  if (row['type'] === 'text' && typeof row['text'] === 'string') return row['text']
  return ''
}

/** A tool the run used, as one short line for the progress list ('' for none). */
export function stepOfLine(row: Record<string, unknown>): string {
  if (row['type'] !== 'assistant') return row['type'] === 'error' ? `error: ${String(row['error'] ?? '')}` : ''
  const message = row['message'] as { content?: unknown } | undefined
  const content = Array.isArray(message?.content) ? message.content : []
  const tools = content
    .filter(part => part && typeof part === 'object' && (part as { type?: unknown }).type === 'tool_use')
    .map(part => {
      const p = part as { name?: unknown; input?: Record<string, unknown> }
      const arg = p.input?.['file_path'] ?? p.input?.['pattern'] ?? p.input?.['command'] ?? ''
      return `${String(p.name ?? 'tool')}${arg ? ` ${String(arg).slice(0, 80)}` : ''}`
    })
  return tools.join(' · ')
}

/** The whole answer so far, from every line: the final `result` wins when it has come. */
export function answerOf(rows: Record<string, unknown>[]): string {
  const result = [...rows].reverse().find(r => r['type'] === 'result' && typeof r['result'] === 'string')
  if (result) return String(result['result'])
  return rows.map(textOfLine).filter(Boolean).join('\n\n')
}

/** What a request carries about the screen: the view, its level, the meeting it shows, the open task. Never a file's
 *  contents. */
export function askContext(route: { name: string; query: URLSearchParams }, task: { level: string; slug: string; title?: string } | null): Record<string, string> {
  const out: Record<string, string> = { view: route.name }
  const level = route.query.get('level')
  if (level) out['level'] = level
  const phase = route.query.get('phase')
  if (phase) out['phase'] = phase
  // a meeting's agenda item: the server links a task it asks for to this meeting file
  const meeting = route.name === 'meeting' || route.name === 'projector' ? route.query.get('file') : null
  if (meeting) out['meeting'] = meeting
  if (task) {
    out['task'] = task.slug
    out['task_level'] = task.level
    if (task.title) out['task_title'] = task.title
  }
  return out
}

/** "About: Board · project · task plot-erps" under the request field. */
export function describeContext(ctx: Record<string, string>): string {
  return [ctx['view'], ctx['level'], ctx['phase'] && `phase ${ctx['phase']}`, ctx['task'] && `task ${ctx['task']}`].filter(Boolean).join(' · ')
}

/** Where a given task went, as the panel and the toast say it. */
export function giveWords(result: GiveResult, projectName: string): string {
  if (result.route === 'board') return `changing it on ${result.level === 'flowie' ? 'your flowie' : 'its hive board'}`
  if (result.route === 'session') return `to your Claude Code session in ${projectName}`
  if (result.route === 'machine') return `sent to ${result.machine ?? result.item?.machine ?? 'another machine'}`
  return 'queued in the background'
}

/** The one line under the request field: what Claude does with it, for the object the panel is about. */
export function requestNote(object: AskObject | undefined, hiveName?: string): string {
  if (object && boardObject(object)) {
    return `Claude answers here, and changes this task on ${object.level === 'flowie' ? 'your flowie' : 'its hive board'} when you ask it to.`
  }
  if (object?.kind === 'stop' && object.level?.startsWith('hive:')) {
    return `Claude answers here; a task you ask for goes to the inbox of ${hiveName ?? object.level.slice(5)}, linked to this meeting.`
  }
  return 'Claude answers here, and does what you ask: a task on a board, or work in the project.'
}

/** The answer without its `## Actions` section: the app applies those lines and lists what it did. */
export function answerText(text: string): string {
  const marks = [...text.matchAll(/^#{1,6}[ \t]*(?:board[ \t]+)?actions[ \t]*:?[ \t]*$/gim)]
  const mark = marks[marks.length - 1]
  if (mark?.index === undefined) return text.trim()
  const end = mark.index + mark[0].length
  const after = /^#{1,6}[ \t]+\S/m.exec(text.slice(end))
  const rest = after ? text.slice(end + after.index).trim() : ''
  return `${text.slice(0, mark.index).trimEnd()}${rest ? `\n\n${rest}` : ''}`.trim()
}

// ── the command centre ────────────────────────────────────────────────────────────────────────

/** How a run ended, as a word (never colour alone). */
export const OUTCOME_WORD: Record<Outcome, string> = {
  review: 'ready for review',
  meeting: 'for the meeting',
  followup: 'with follow-up tasks',
  blocked: 'blocked',
  question: 'asks you',
}

export interface CentreGroups {
  /** review (a question among them) or blocked: the person decides */
  needs: CentreItem[]
  running: CentreItem[]
  /** queued, sent to Claude Code, waiting for a limit */
  queue: CentreItem[]
  /** accepted, rejected or cancelled today */
  done: CentreItem[]
}

const stamp = (value: string | null | undefined) => String(value ?? '')

/** The command centre's sections, each in the order the person reads it: what asks or is stuck first. */
export function centreGroups(items: CentreItem[]): CentreGroups {
  const by = (states: AgentState[]) => items.filter(i => states.includes(i.state))
  const urgent = (i: CentreItem) => Number(i.state === 'blocked' || i.outcome === 'question')
  const needs = by(['review', 'blocked']).sort((a, b) => urgent(b) - urgent(a) || stamp(a.finished ?? a.updated).localeCompare(stamp(b.finished ?? b.updated)))
  const queue = by(['waiting', 'sent', 'queued']).sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting') || stamp(a.created).localeCompare(stamp(b.created)))
  const done = by(['accepted', 'rejected', 'cancelled']).sort((a, b) => stamp(b.updated).localeCompare(stamp(a.updated)))
  return { needs, running: by(['running']), queue, done }
}

/** What an item's state says, with its outcome when it has one: "ready for review · asks you". */
export function stateWords(item: Pick<AgentItem, 'state' | 'outcome' | 'followups'>): string {
  if (item.state === 'review' && item.outcome && item.outcome !== 'review') {
    const n = item.followups?.length ?? 0
    return `${STATE.review.word} · ${item.outcome === 'followup' && n ? `${n} follow-up ${n === 1 ? 'task' : 'tasks'}` : OUTCOME_WORD[item.outcome]}`
  }
  return STATE[item.state].word
}

const money = (usd: number) => `$${usd.toFixed(2)}`

/** What a run used against its per-run limits: "3 / 40 turns · $0.12 / $2.00". */
export function usageText(item: Pick<CentreItem, 'turns' | 'usd' | 'limits'>): string {
  const max = (metric: string) => item.limits.find((l: AgentLimit) => l.metric === metric && l.per === 'run')?.max
  const turns = max('turns')
  const usd = max('usd')
  return `${item.turns}${turns ? ` / ${turns}` : ''} ${(turns ?? item.turns) === 1 ? 'turn' : 'turns'} · ${money(item.usd)}${usd ? ` / ${money(usd)}` : ''}`
}

/** The day's spending: "$0.24 today of $5.00", or "$0.24 today" without a budget. */
export function spendText(spent: number, budget: number | null): string {
  return `${money(spent)} today${budget ? ` of ${money(budget)}` : ''}`
}

/** Where a task goes: "to your session in Oddball EEG", "in the background", "on lab-server". */
export function routeText(route: 'session' | 'background' | 'machine' | 'board', projectName?: string | null, machine?: string): string {
  if (route === 'session') return `to your session${projectName ? ` in ${projectName}` : ''}`
  if (route === 'machine') return `on ${machine ?? 'another machine'}`
  if (route === 'board') return 'on its own board'
  return 'in the background'
}

/** Where `auto` sends a task now: the project's live Claude Code session when there is one, else the background. */
export function autoRoute(liveSession: boolean | undefined): 'session' | 'background' {
  return liveSession ? 'session' : 'background'
}

export const TRIAGE_WORD: Record<TriageAction, string> = {
  now: 'start it today',
  snooze: 'snooze until tomorrow',
  done: 'dismiss the notice',
  board: 'plan it on a board',
  agent: 'give it to Claude',
}
