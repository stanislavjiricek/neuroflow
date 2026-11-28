// When a consolidation of the project wiki is due (neuroflow-core → Command lifecycle, Consolidation check; the
// wiki-protocol skill → Consolidate workflow). The prose makes the same check and offers it at most once a day; the
// mod only shows it on the band. Pure reading: nothing here writes.
import type { NfIo } from './io'
import { join } from './paths'

export const DEFAULT_DAYS = 14
export const DEFAULT_SESSIONS = 10

const DAY_MS = 24 * 60 * 60 * 1000
const MARK = /^## \[(\d{4}-\d{2}-\d{2})\] consolidate\b/
const SESSION_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/

/** The date of the last `## [YYYY-MM-DD] consolidate` line in a wiki's log.md; null when it has none. */
export const lastConsolidation = (log: string | null): string | null => {
  let found: string | null = null
  for (const line of (log ?? '').split(/\r?\n/)) {
    const match = MARK.exec(line)
    if (match !== null) found = match[1] ?? found
  }
  return found
}

const whole = (yaml: string | null, key: string, fallback: number): number => {
  const match = new RegExp(`^${key}:\\s*(\\d+)\\s*(?:#.*)?$`, 'm').exec(yaml ?? '')
  const value = match === null ? Number.NaN : Number.parseInt(match[1] ?? '', 10)
  return Number.isFinite(value) && value > 0 ? value : fallback
}

/** The person's thresholds from ~/.neuroflow/user.yaml (neuroflow-core → Personal layer), with the defaults. */
export const thresholds = (userYaml: string | null): { days: number; sessions: number } => ({
  days: whole(userYaml, 'consolidate_after_days', DEFAULT_DAYS),
  sessions: whole(userYaml, 'consolidate_after_sessions', DEFAULT_SESSIONS),
})

export type ConsolidationInput = {
  /** The project wiki's log.md, null when it has none. */
  log: string | null
  /** The text of each reasoning/*.jsonl. */
  reasoning: readonly string[]
  /** The dates of the files in sessions/. */
  sessionDays: readonly string[]
  userYaml: string | null
  nowMs: number
}

/** Why a consolidation is due, in plain words, or null: the oldest decision since the mark, then the session days. */
export const consolidationDue = (input: ConsolidationInput): string | null => {
  const mark = lastConsolidation(input.log)
  const limits = thresholds(input.userYaml)
  let oldest: number | null = null
  for (const text of input.reasoning) {
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue
      let at: unknown = null
      try {
        at = (JSON.parse(line) as { at?: unknown }).at
      } catch {
        continue
      }
      if (typeof at !== 'string' || (mark !== null && at.slice(0, 10) <= mark)) continue
      const ms = Date.parse(at)
      if (Number.isFinite(ms) && (oldest === null || ms < oldest)) oldest = ms
    }
  }
  if (oldest !== null) {
    const age = Math.floor((input.nowMs - oldest) / DAY_MS)
    if (age > limits.days) return `the oldest decision not yet in the wiki is ${age} days old`
  }
  const days = new Set(input.sessionDays.filter(day => mark === null || day > mark)).size
  if (days >= limits.sessions) return `${days} session days since the last consolidation`
  return null
}

/** Reads what consolidationDue needs for the project at `root`; null when the project has no wiki or forbids capture. */
export const loadConsolidation = async (io: NfIo, root: string, home: string | null, nowMs: number, wikiCapture: string | null): Promise<string | null> => {
  const wiki = join(root, '.neuroflow/wiki')
  if (wikiCapture === 'forbid' || !(await io.exists(join(wiki, 'index.md')))) return null
  const reasoningDir = join(root, '.neuroflow/reasoning')
  const reasoning: string[] = []
  for (const entry of await io.list(reasoningDir)) {
    if (entry.isDir || !entry.name.endsWith('.jsonl')) continue
    const text = await io.read(join(reasoningDir, entry.name))
    if (text !== null) reasoning.push(text)
  }
  const sessionDays: string[] = []
  for (const entry of await io.list(join(root, '.neuroflow/sessions'))) {
    const day = entry.isDir ? null : SESSION_FILE.exec(entry.name)?.[1]
    if (day) sessionDays.push(day)
  }
  return consolidationDue({
    log: await io.read(join(wiki, 'log.md')),
    reasoning,
    sessionDays,
    userYaml: home === null ? null : await io.read(join(home, '.neuroflow/user.yaml')),
    nowMs,
  })
}
