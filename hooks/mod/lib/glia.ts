// glia — the background service's state as the mod shows it (neuroflow-core → glia). The card and the band read one
// file, .neuroflow/glia/local/status.json, which glia.py writes; the nf-glia pane asks `glia.py status --json` (as
// /neuroflow:glia does) and `glia.py logs <job> --json`, and reads rules.json for each rule's watch, pattern and recipe.
// The mod never runs a job, approves, pauses or resumes a rule, and never writes a glia file itself.
// Pure helpers: the card above the prompt when a session starts, the band line while a job runs, which failures to
// toast, the pane's rows, and whether an edit touches the running job. The feature that draws them is features/glia.tsx;
// without the mod, /neuroflow:glia says the same in prose.
import type { NfGliaJob, NfGliaLimit, NfGliaPane, NfGliaQueued, NfGliaRule, NfGliaRuleRow, NfGliaRun, NfGliaStatus } from '../../../types'
import { MARK, fit, widthClass } from './layout'

export const STATUS_FILE = '.neuroflow/glia/local/status.json'
/** A heartbeat older than this means the service is not running here: three passes of a minute, and some slack. */
export const ALIVE_MS = 210_000
/** How often an open session re-reads status.json while the project uses glia. */
export const POLL_MS = 30_000
/** The most rows the card takes. */
export const CARD_ROWS = 8

export type GliaTone = 'text' | 'dim' | 'suggestion' | 'warning' | 'error'
export type GliaRow = { text: string; tone: GliaTone }

const str = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const obj = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const time = (value: unknown): number | null => {
  const text = str(value)
  if (text === null) return null
  const parsed = Date.parse(text)
  return Number.isNaN(parsed) ? null : parsed
}

/** status.json as the mod needs it, or null when it is missing, unreadable or written by a newer glia. */
export const parseGliaStatus = (text: string | null): NfGliaStatus | null => {
  if (text === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const s = obj(raw)
  const schema = num(s.glia_status)
  if (schema === null || schema > 1) return null
  const service = obj(s.service)
  const running = obj(s.running)
  const auth = obj(s.auth)
  const since = obj(s.since_seen)
  const rules: NfGliaRule[] = list(s.rules).map(obj).flatMap(rule => {
    const id = str(rule.id)
    return id === null ? [] : [{ id, state: str(rule.state) ?? 'unknown', detail: str(rule.detail) ?? '', runsOn: str(rule.runs_on) }]
  })
  const limits: NfGliaLimit[] = list(s.limits).map(obj).flatMap(limit => {
    const metric = str(limit.metric)
    const max = num(limit.max)
    return metric === null || max === null
      ? []
      : [{ metric, max, per: str(limit.per) ?? '', scope: str(limit.scope) ?? '', onHit: str(limit.on_hit) ?? '', used: num(limit.used), hit: limit.hit === true, rule: str(limit.rule) }]
  })
  const recent: NfGliaRun[] = list(s.recent).map(obj).map(run => ({
    at: time(run.at),
    rule: str(run.rule) ?? '',
    unit: str(run.unit) ?? '',
    job: str(run.job) ?? '',
    status: str(run.status) ?? '',
    usd: num(run.usd) ?? 0,
    error: str(run.error),
  }))
  const rule = str(running.rule)
  return {
    host: str(s.host),
    machineOn: s.machine_on === true,
    installed: service.installed === true,
    heartbeat: time(service.heartbeat),
    stopped: s.stopped === true,
    paused: str(s.project_paused) !== null || str(s.machine_paused) !== null,
    running: rule === null ? null : { rule, unit: str(running.unit) ?? '', since: time(running.since), job: str(running.job) },
    queued: num(s.queued) ?? 0,
    settling: num(s.settling) ?? 0,
    rules,
    limits,
    recent,
    seenAt: time(s.seen_at),
    sinceSeen: { done: num(since.done) ?? 0, failed: num(since.failed) ?? 0, usd: num(since.usd) ?? 0 },
    login: { loggedIn: typeof auth.logged_in === 'boolean' ? auth.logged_in : null, expiresAt: time(auth.expires_at), expiring: auth.expiring === true },
    usageWaitUntil: time(s.usage_wait_until),
    writtenAt: time(s.written_at),
  }
}

/** Whether the service beat recently enough to count as running on this machine. */
export const isAlive = (status: NfGliaStatus, nowMs: number): boolean => status.heartbeat !== null && nowMs - status.heartbeat < ALIVE_MS

/** Every rule that is not disabled runs on another machine: this one only watches. */
export const runsElsewhere = (status: NfGliaStatus): string | null => {
  const live = status.rules.filter(rule => rule.state !== 'disabled')
  if (live.length === 0 || !live.every(rule => rule.state === 'other-host')) return null
  const hosts = [...new Set(live.map(rule => rule.runsOn ?? 'another machine'))]
  return hosts.join(', ')
}

const minutes = (fromMs: number | null, nowMs: number): string => {
  if (fromMs === null) return ''
  const m = Math.max(0, Math.round((nowMs - fromMs) / 60_000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

const days = (toMs: number, nowMs: number): string => {
  const d = Math.ceil((toMs - nowMs) / 86_400_000)
  return d <= 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`
}

const clock = (atMs: number): string => {
  const date = new Date(atMs)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

const usd = (value: number): string => `$${value.toFixed(2)}`

/** The runs since `sinceMs` (all recent runs when null), counted the way the card says them. */
export const sinceVisit = (status: NfGliaStatus, sinceMs: number | null): { done: number; failed: number; usd: number } => {
  const runs = status.recent.filter(run => sinceMs === null || (run.at !== null && run.at > sinceMs))
  return {
    done: runs.filter(run => run.status === 'done').length,
    failed: runs.filter(run => run.status === 'failed' || run.status === 'limit').length,
    usd: runs.reduce((sum, run) => sum + run.usd, 0),
  }
}

/** The short name of a unit: its last part, so a deep recording path fits the row. */
const unitName = (unit: string): string => unit.split('/').filter(part => part !== '').pop() ?? unit

/** The warning rows: the card's variants (not running here, a rule changed, the login, another host, stopped). */
export const gliaWarnings = (status: NfGliaStatus, nowMs: number): GliaRow[] => {
  const rows: GliaRow[] = []
  const elsewhere = runsElsewhere(status)
  const active = status.rules.some(rule => rule.state === 'active' || rule.state === 'limit-wait')
  if (status.stopped) rows.push({ text: '⚠ stopped by the kill switch — /neuroflow:glia --resume', tone: 'warning' })
  if (!status.machineOn && elsewhere === null && status.rules.length > 0) {
    rows.push({ text: '⚠ glia is off on this machine — glia: on in ~/.neuroflow/user.yaml', tone: 'warning' })
  } else if (active && !isAlive(status, nowMs)) {
    rows.push({ text: `⚠ not running on this machine${status.installed ? ' (installed, no heartbeat)' : ''} — /neuroflow:glia --install`, tone: 'warning' })
  }
  for (const rule of status.rules.filter(item => item.state === 'changed').slice(0, 2)) {
    rows.push({ text: `⚠ rule ${rule.id} changed — paused until /neuroflow:glia --approve`, tone: 'warning' })
  }
  if (status.login.loggedIn === false) rows.push({ text: '⚠ Claude Code is not logged in here — command rules cannot run', tone: 'warning' })
  else if (status.login.expiring && status.login.expiresAt !== null) {
    rows.push({ text: `⚠ login expires ${days(status.login.expiresAt, nowMs)} — claude auth login, or claude setup-token`, tone: 'warning' })
  }
  if (elsewhere !== null) rows.push({ text: `· runs on ${elsewhere}, not on this machine`, tone: 'suggestion' })
  if (status.usageWaitUntil !== null && status.usageWaitUntil > nowMs) {
    rows.push({ text: `· waiting for the plan's usage limit to reset at ${clock(status.usageWaitUntil)}`, tone: 'dim' })
  }
  return rows
}

/** One limit as `usd 3.20/10 per week`, marked when hit. */
const limitText = (limit: NfGliaLimit): string => {
  const used = limit.used === null ? '' : `${limit.metric === 'usd' ? limit.used.toFixed(2) : String(Math.round(limit.used * 10) / 10)}/`
  return `${limit.hit ? '⚠ ' : ''}${limit.metric} ${used}${limit.max} per ${limit.per}`
}

/**
 * The card above the prompt when a session starts in a glia project: since the last visit (done, failed, cost), the
 * running job, the queue, the rules and the limits — and the variants' warnings first. Each row cut to `columns`.
 */
export const gliaCard = (status: NfGliaStatus, nowMs: number, sinceMs: number | null, columns: number): GliaRow[] => {
  const narrow = widthClass(columns) === 'narrow'
  const alive = isAlive(status, nowMs)
  const state = status.stopped ? 'stopped' : status.running !== null ? 'running' : runsElsewhere(status) !== null ? 'watching' : alive ? 'idle' : 'not running here'
  const rows: GliaRow[] = [{ text: `${MARK} glia${status.host === null || narrow ? '' : ` · ${status.host}`} · ${state}`, tone: 'text' }]
  rows.push(...gliaWarnings(status, nowMs))
  const visit = sinceVisit(status, sinceMs)
  const lead = sinceMs === null ? 'recent runs' : narrow ? 'since last visit' : 'since your last visit'
  rows.push(
    visit.done + visit.failed === 0
      ? { text: `${lead}: nothing ran`, tone: 'dim' }
      : { text: `${lead}: ${visit.done} done · ${visit.failed} failed · ${usd(visit.usd)}`, tone: visit.failed > 0 ? 'error' : 'text' },
  )
  if (status.running !== null) {
    rows.push({ text: `↻ ${status.running.rule} on ${unitName(status.running.unit)}${status.running.since === null ? '' : ` · ${minutes(status.running.since, nowMs)}`}`, tone: 'suggestion' })
  }
  if (status.queued + status.settling > 0) rows.push({ text: `queue: ${status.queued} ready · ${status.settling} settling`, tone: 'dim' })
  const counts = new Map<string, number>()
  for (const rule of status.rules) counts.set(rule.state, (counts.get(rule.state) ?? 0) + 1)
  if (status.rules.length > 0) rows.push({ text: `rules: ${[...counts].map(([word, n]) => `${n} ${word}`).join(' · ')}`, tone: 'dim' })
  const limits = status.limits.filter(limit => limit.used !== null)
  if (limits.length > 0) rows.push({ text: `limits: ${limits.slice(0, narrow ? 1 : 3).map(limitText).join(' · ')}`, tone: limits.some(limit => limit.hit) ? 'warning' : 'dim' })
  return rows.slice(0, CARD_ROWS).map(row => ({ ...row, text: fit(row.text, Math.max(8, columns)) }))
}

/** The band's line while a job runs, or null. */
export const gliaBandLine = (status: NfGliaStatus, nowMs: number, columns: number): GliaRow | null => {
  if (status.running === null) return null
  const since = status.running.since === null ? '' : ` · ${minutes(status.running.since, nowMs)}`
  return { text: fit(`↻ glia: ${status.running.rule} on ${unitName(status.running.unit)}${since}`, Math.max(8, columns)), tone: 'suggestion' }
}

/** Failed runs since `sinceMs` not toasted yet, oldest first. */
export const newFailures = (status: NfGliaStatus, sinceMs: number, toasted: readonly string[]): NfGliaRun[] =>
  status.recent.filter(run => (run.status === 'failed' || run.status === 'limit') && run.at !== null && run.at > sinceMs && run.job !== '' && !toasted.includes(run.job))

/** The toast for one failed run. */
export const failureToast = (run: NfGliaRun): string =>
  `neuroflow: glia job failed — ${run.rule} on ${unitName(run.unit)}${run.error === null ? '' : `: ${fit(run.error, 80)}`} — /neuroflow:glia --logs`

// ── the nf-glia pane ──────────────────────────────────────────────────────────────────────────

export const GLIA_SCRIPT = 'skills/phase-glia/scripts/glia.py'
export const RULES_FILE = '.neuroflow/glia/rules.json'

/** What a rule in rules.json says (phase-glia → Rules): on or off, what starts it, what it runs, its own limits. */
export type RuleDef = { enabled: boolean; trigger: string; recipe: string; script: string | null; limits: string[] }

/** A limit entry as one short phrase: `runs 40 per day`. */
const limitPhrase = (limit: Record<string, unknown>): string | null => {
  const metric = str(limit.metric)
  const max = num(limit.max)
  return metric === null || max === null ? null : `${metric} ${max} per ${str(limit.per) ?? 'run'}`
}

/** The rules of .neuroflow/glia/rules.json by id; none when it is missing or not JSON. */
export const parseRuleDefs = (rulesJson: string | null): Record<string, RuleDef> => {
  let raw: unknown = null
  try {
    raw = rulesJson === null ? null : JSON.parse(rulesJson)
  } catch {
    raw = null
  }
  const out: Record<string, RuleDef> = {}
  for (const rule of list(obj(raw).rules).map(obj)) {
    const id = str(rule.id)
    if (id === null) continue
    const schedule = obj(rule.schedule)
    const run = obj(rule.run)
    const at = str(schedule.at)
    const trigger = str(rule.watch) !== null
      ? `watch ${str(rule.watch)} · ${str(rule.pattern) ?? '*'}`
      : str(schedule.every) !== null
        ? `every ${str(schedule.every)}${str(schedule.weekday) === null ? '' : ` ${str(schedule.weekday)}`}${at === null ? '' : ` at ${at}`}`
        : 'no trigger'
    const script = str(run.script)
    const command = str(run.command)
    const recipe = script !== null ? `script ${script}` : command !== null ? `claude ${command}` : str(run.prompt) !== null ? 'claude prompt' : 'no recipe'
    out[id] = { enabled: rule.enabled === true, trigger, recipe, script, limits: list(rule.limits).map(obj).map(limitPhrase).filter((item): item is string => item !== null) }
  }
  return out
}

/**
 * `glia.py status --json` and the rules file as the pane shows them: the status the card reads too, each rule with its
 * trigger, recipe and limits, the queue, the recent jobs (newest first) and what needs a person. Null when the answer
 * is no glia status (a project without rules.json, an error).
 */
export const parseGliaPane = (stdout: string, rulesJson: string | null, nowMs: number): NfGliaPane | null => {
  const status = parseGliaStatus(stdout)
  if (status === null) return null
  let raw: Record<string, unknown> = {}
  try {
    raw = obj(JSON.parse(stdout))
  } catch {
    return null
  }
  const defs = parseRuleDefs(rulesJson)
  const rules: NfGliaRuleRow[] = status.rules.map(rule => {
    const def = defs[rule.id]
    return { id: rule.id, on: def?.enabled ?? rule.state !== 'disabled', state: rule.state, detail: rule.detail, trigger: def?.trigger ?? '', recipe: def?.recipe ?? '', limits: def?.limits ?? [] }
  })
  const queue: NfGliaQueued[] = list(raw.queue).map(obj).flatMap(item => {
    const rule = str(item.rule)
    return rule === null ? [] : [{ rule, unit: str(item.unit) ?? '', ready: item.ready === true, settles: time(item.settles) }]
  })
  const runs: NfGliaJob[] = list(raw.recent).map(obj).map(run => ({
    at: time(run.at),
    rule: str(run.rule) ?? '',
    unit: str(run.unit) ?? '',
    job: str(run.job) ?? '',
    status: str(run.status) ?? '',
    minutes: num(run.minutes),
    usd: num(run.usd) ?? 0,
    turns: num(run.turns),
    error: str(run.error),
  })).reverse()
  const attention = list(raw.attention).flatMap(item => (str(item) === null ? [] : [String(item)]))
  return { status, rules, queue, runs, attention, detail: null, at: null, loadedAt: nowMs }
}

/** A job's result as a glyph and a word: `✔ done`, `⚠ recovered by Claude · review`, `✖ failed`, `⚠ limit`, `· waiting`. */
export const jobResult = (status: string): { glyph: string; word: string; tone: GliaTone } =>
  status === 'done'
    ? { glyph: '✔', word: 'done', tone: 'text' }
    : status === 'recovered'  // #299: the script failed and an on_failure run finished it — the person reviews it
      ? { glyph: '⚠', word: 'recovered by Claude · review', tone: 'warning' }
    : status === 'failed'
      ? { glyph: '✖', word: 'failed', tone: 'error' }
      : status === 'limit' || status === 'usage-limit'
        ? { glyph: '⚠', word: status === 'limit' ? 'limit' : 'usage limit', tone: 'warning' }
        : { glyph: '·', word: status === '' ? 'unknown' : status, tone: 'dim' }

/** How long a job took: `3 min`, `under 1 min`, `1 h 5 min`; empty when unknown. */
export const duration = (minutes: number | null): string =>
  minutes === null ? '' : minutes < 1 ? 'under 1 min' : minutes < 60 ? `${Math.round(minutes)} min` : `${Math.floor(minutes / 60)} h ${Math.round(minutes % 60)} min`

/** A recent job as one row: `14:02  c.xdf  ✖ failed  3 min` — the time, the file, the result, the duration. */
export const jobRow = (job: NfGliaJob): string =>
  [job.at === null ? '--:--' : clock(job.at), unitName(job.unit) || job.rule, `${jobResult(job.status).glyph} ${jobResult(job.status).word}`, duration(job.minutes)].filter(part => part !== '').join('  ')

/** A rule as one row: `● on  intake-qc · active · watch sourcedata · *.xdf → script qc.py · runs 40 per day`. */
export const ruleRow = (rule: NfGliaRuleRow, narrow: boolean): { head: string; more: string } => {
  const head = `${rule.on ? '● on ' : '○ off'} ${rule.id} · ${rule.state}${rule.detail === '' ? '' : ` (${rule.detail})`}`
  const more = [rule.trigger !== '' && rule.recipe !== '' ? `${rule.trigger} → ${rule.recipe}` : rule.trigger || rule.recipe, ...rule.limits].filter(part => part !== '').join(' · ')
  return narrow ? { head, more } : { head: more === '' ? head : `${head} · ${more}`, more: '' }
}

/** A queued unit as one row: `· intake-qc  d.xdf  ready`, or `settling until 14:05`. */
export const queueRow = (item: NfGliaQueued): string =>
  `· ${item.rule}  ${unitName(item.unit)}  ${item.ready ? 'ready' : `settling${item.settles === null ? '' : ` until ${clock(item.settles)}`}`}`

/** A limit as one row, in numbers: `usd 3.20/10 per week · 32% · project, pause`, `⚠` when hit. */
export const limitRow = (limit: NfGliaLimit): string => {
  const used = limit.used === null ? null : limit.metric === 'usd' ? limit.used.toFixed(2) : String(Math.round(limit.used * 10) / 10)
  const share = limit.used === null || limit.max <= 0 ? '' : ` · ${Math.round((limit.used / limit.max) * 100)}%`
  return `${limit.hit ? '⚠ ' : ''}${limit.metric} ${used === null ? '' : `${used}/`}${limit.max} per ${limit.per}${share} · ${[limit.rule === null ? limit.scope : `rule ${limit.rule}`, limit.onHit].filter(part => part !== '').join(', ')}${limit.hit ? ' · hit' : ''}`
}

/** The job's details: what ran on what, its result, time and cost, and its error. */
export const jobDetail = (job: NfGliaJob): string[] => [
  `${job.rule} on ${job.unit}`,
  `${jobResult(job.status).glyph} ${jobResult(job.status).word}${job.at === null ? '' : ` · started ${clock(job.at)}`}${job.minutes === null ? '' : ` · ${duration(job.minutes)}`} · $${job.usd.toFixed(2)}${job.turns === null || job.turns === 0 ? '' : ` · ${job.turns} turns`}`,
  ...(job.error === null ? [] : [`error: ${job.error}`]),
]

/** The last lines of a job's log from `glia.py logs <job> --json`, or null. */
export const logTail = (stdout: string, lines = 8): string[] | null => {
  try {
    const log = str(obj(JSON.parse(stdout)).log)
    return log === null ? null : log.replace(/\r\n/g, '\n').split('\n').filter(line => line.trim() !== '').slice(-lines)
  } catch {
    return null
  }
}

/** The project-relative path as glia's units and scripts name it: forward slashes, no `./`. */
const relPath = (path: string): string => path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')

/**
 * Whether an edit of `rel` (project-relative) touches what the running job processes: its unit (a file, or a folder
 * and what is in it) or its recipe's script.
 */
export const touchesJob = (rel: string, running: { unit: string }, script: string | null): boolean => {
  const file = relPath(rel)
  const unit = relPath(running.unit)
  return (unit !== '' && (file === unit || file.startsWith(`${unit}/`))) || (script !== null && file === relPath(script))
}

/** The band's warning while a job processes a file the person edited. */
export const editWarningLine = (warning: { file: string; rule: string }, columns: number): GliaRow => ({
  text: fit(`⚠ you edited ${warning.file} while glia's ${warning.rule} job processes it — check its result: /neuroflow:glia`, Math.max(8, columns)),
  tone: 'warning',
})
