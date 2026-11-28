// The AI area's pure pieces (tested): the agent's states as a glyph and a word, the block an assign
// form makes, the text of a streamed `claude -p` line, the context an ask carries, and how a triage
// suggestion reads.

import type { AgentBlock, AgentItem, AgentState, GiveBody, GiveResult, TriageAction } from '../../api/ai'
import type { GlyphName } from '../../design/Glyph'
import { givesSlug, objectText, type AskObject } from './ask-object'

export const AGENT = 'agent'

/** Every state has a glyph and a word (neuroflow-develop → Visual style: never colour alone). */
export const STATE: Record<AgentState, { glyph: GlyphName; word: string }> = {
  queued: { glyph: 'not-started', word: 'queued' },
  sent: { glyph: 'next', word: 'sent to Claude Code' },
  running: { glyph: 'current', word: 'working' },
  waiting: { glyph: 'warn', word: 'waiting' },
  review: { glyph: 'soon', word: 'ready for review' },
  accepted: { glyph: 'visited', word: 'accepted' },
  rejected: { glyph: 'none', word: 'rejected' },
  cancelled: { glyph: 'none', word: 'cancelled' },
}

export const OPEN: AgentState[] = ['queued', 'sent', 'running', 'waiting', 'review']

/** The queue as the person reads it: what needs them first (review, waiting), then running, then the rest. */
export function queueOrder(items: AgentItem[]): AgentItem[] {
  const rank: Record<string, number> = { review: 0, waiting: 1, running: 2, sent: 3, queued: 4 }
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

/** What an ask carries about the screen: the view, its level, the open task. Never a file's contents. */
export function askContext(route: { name: string; query: URLSearchParams }, task: { level: string; slug: string; title?: string } | null): Record<string, string> {
  const out: Record<string, string> = { view: route.name }
  const level = route.query.get('level')
  if (level) out['level'] = level
  const phase = route.query.get('phase')
  if (phase) out['phase'] = phase
  if (task) {
    out['task'] = task.slug
    out['task_level'] = task.level
    if (task.title) out['task_title'] = task.title
  }
  return out
}

/** "About: Board · project · task plot-erps" under the ask field. */
export function describeContext(ctx: Record<string, string>): string {
  return [ctx['view'], ctx['level'], ctx['phase'] && `phase ${ctx['phase']}`, ctx['task'] && `task ${ctx['task']}`].filter(Boolean).join(' · ')
}

/** Where a given task went, as the panel and the toast say it. */
export function giveWords(result: GiveResult, projectName: string): string {
  if (result.route === 'session') return `to your Claude Code session in ${projectName}`
  if (result.route === 'machine') return `sent to ${result.item?.machine ?? 'another machine'}`
  return 'queued in the background'
}

/** The body of "Give a task" (POST /api/ai/give): a project task goes as its slug; anything else becomes a new task
 *  "{instruction}" with the object as its note; without an object, the note says which view it came from. */
export function giveBody(instruction: string, object: AskObject | undefined, context: Record<string, string>): GiveBody | null {
  if (object && givesSlug(object)) return { ...(object.project ? { project: object.project } : {}), slug: object.id, to: 'auto' }
  const title = instruction.replace(/\s+/g, ' ').trim()
  if (!title) return null
  if (!object) return { title, notes: `Given from the ${describeContext(context) || 'app'} view of the neuroflow app.`, to: 'auto' }
  return { ...(object.project ? { project: object.project } : {}), title, notes: objectText(object), object, to: 'auto' }
}

export const TRIAGE_WORD: Record<TriageAction, string> = {
  now: 'start it today',
  snooze: 'snooze until tomorrow',
  done: 'mark it done',
  board: 'plan it on a board',
  agent: 'give it to Claude',
}
