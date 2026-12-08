// The neuroflow app (commands/app.md) as the mod sees it: the instant /neuroflow:app and the bridge from the app to
// the live session. Pure helpers and NfIo helpers only; features/app.ts and the band in features/views.tsx hold the `$`.
//  - /neuroflow:app, --status, --stop, --screen and --offline run skills/phase-app/scripts/app.py (one executable home) and are
//    answered with one line; --remote, and anything else, goes to the prose.
//  - ~/.neuroflow/app/requests.jsonl is the bridge: app_server.py appends `{id, at, command, context, project,
//    status: "pending"}` for each command the person sends from the app. The file is append-only and a request's state
//    is its last line: the mod appends `{id, at, status: "taken" | "dismissed", by: "mod"}` when the person takes or
//    dismisses it on the band, and never edits a line in place.
//  - ~/.neuroflow/app/sessions/{session}.json is the session's heartbeat `{session, cwd, at, version}`: written on every
//    look at the bridge, removed by app.py session-end when the session ends. The app reads it as a live session
//    while it is under SESSION_FRESH_MS old (GET /api/ai/sessions, POST /api/ai/give).
import type { NfAppRequest } from '../../../types'
import type { NfIo } from './io'
import { folderKey, join, toSlash } from './paths'
import { parseJson, runScript } from './scripts'
import type { ScriptRun } from './scripts'

export const APP_SCRIPT = 'skills/phase-app/scripts/app.py'
export const APP_COMMAND = 'neuroflow:app'

/** How often the bridge looks for a new request while no turn runs. */
export const BRIDGE_POLL_MS = 5_000
/** A request older than this is not offered: the person asked for it in another moment. */
export const REQUEST_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** How long each app.py mode may take: open waits up to 8 s for a fresh server (and stops one of another version first). */
export const APP_TIMEOUT_MS = { open: 45_000, status: 15_000, stop: 30_000, mark: 15_000 } as const

// ── /neuroflow:app in code ──────────────────────────────────────────────────────────────────────

export type AppMode = 'open' | 'screen' | 'offline' | 'status' | 'stop'

/** The modes the mod answers itself: no flag, --screen, --offline, --status, --stop. Null hands the command to the prose (--remote). */
export const appMode = (args: string): AppMode | null => {
  const flag = args.trim()
  if (flag === '') return 'open'
  const match = /^--(screen|offline|status|stop)$/.exec(flag)
  return match === null ? null : (match[1] as AppMode)
}

/** app.py's arguments for a mode, run with the session's working folder as the context. */
export const appArgs = (mode: AppMode, cwd: string): string[] => {
  if (mode === 'status' || mode === 'stop') return [mode, '--json']
  return ['open', '--root', cwd, ...(mode === 'screen' ? ['--screen'] : mode === 'offline' ? ['--offline'] : []), '--json']
}

/** What app.py --json prints, as far as the answer reads it. */
export type AppJson = { url?: unknown; port?: unknown; pid?: unknown; started?: unknown; version?: unknown; clients?: unknown; stopped?: unknown }

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** The last line of a script's error output: app.py's own message. */
const lastLine = (text: string): string => text.trim().split(/\r?\n/).pop()?.trim() ?? ''

/**
 * The one line /neuroflow:app answers with, for each state a glyph and a word (✔ open, running, stopped · ○ not
 * running · ✖ did not start, did not stop, no Python): the URL it opened, or the error with its fix. The URL holds the
 * app's sign-in token for this machine (commands/app.md): it is shown here, never pasted anywhere else.
 */
export const appAnswer = (mode: AppMode, run: ScriptRun): string => {
  if (run.python === null) return '✖ app: no Python found — install Python 3.10 or newer (python.org), then run /neuroflow:app again'
  const data = parseJson<AppJson>(run.stdout)
  const error = lastLine(run.stderr).replace(/^app:\s*/, '')
  if (mode === 'status') {
    if (run.exitCode === 1) return '○ app not running — /neuroflow:app starts it'
    const port = num(data?.port)
    if (run.exitCode !== 0 || port === null) return `✖ app status unknown: ${error || 'no answer from app.py'}`
    const windows = num(data?.clients) ?? 0
    const version = typeof data?.version === 'string' ? `, neuroflow ${data.version}` : ''
    return `✔ app running on port ${port} (process ${num(data?.pid) ?? '?'}${version}, ${windows} window${windows === 1 ? '' : 's'} open)`
  }
  if (mode === 'stop') {
    if (run.exitCode === 1) return '○ app was not running'
    if (run.exitCode === 0) return '✔ app stopped'
    const pid = num(data?.pid)
    return pid === null
      ? `✖ app did not stop: ${error || 'no answer from app.py'}`
      : `✖ app did not stop: process ${pid} is still running — end it by hand (taskkill /PID ${pid} /F on Windows, kill ${pid} elsewhere)`
  }
  const url = typeof data?.url === 'string' ? data.url : null
  const port = num(data?.port)
  if (run.exitCode === 0 && url !== null && port !== null) {
    const how = mode === 'screen' ? ' as a shared screen' : mode === 'offline' ? ' offline: nothing is pulled or sent until you go online' : ''
    return `✔ app open${how} (port ${port}${data?.started === true ? ', started' : ''}): ${url}`
  }
  if (/did not start/.test(error)) {
    return `✖ app did not start: ${error} — its last lines say why; the usual causes are Python older than 3.10 or a home folder that cannot be written`
  }
  return `✖ app did not open: ${error || `app.py exited with ${run.exitCode}`} — /neuroflow:app --status says whether a server runs`
}

// ── the bridge ──────────────────────────────────────────────────────────────────────────────────

/** ~/.neuroflow/app/requests.jsonl under the home folder. */
export const requestsPath = (home: string): string => join(toSlash(home), '.neuroflow/app/requests.jsonl')

const asObject = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

/** A command the band may offer: one line starting with `/`, at most 500 characters (app_server.py's own check). */
export const isOfferable = (command: string): boolean => /^\/[^\u0000-\u001f\u007f]{1,499}$/.test(command)

type Row = { id: string; at: string | null; command: string | null; project: string | null; status: string | null }

/**
 * Every request in requests.jsonl, by id: the fields of its `pending` line, and the status of its last line (the
 * truth). A line that is not a JSON object with an id is skipped.
 */
export const foldRequests = (text: string | null): Map<string, Row> => {
  const rows = new Map<string, Row>()
  for (const line of (text ?? '').split(/\r?\n/)) {
    if (line.trim() === '') continue
    let data: Record<string, unknown> | null
    try {
      data = asObject(JSON.parse(line))
    } catch {
      continue
    }
    if (data === null || typeof data.id !== 'string' || data.id === '') continue
    const before = rows.get(data.id)
    rows.set(data.id, {
      id: data.id,
      at: before?.at ?? (typeof data.at === 'string' ? data.at : null),
      command: before?.command ?? (typeof data.command === 'string' ? data.command : null),
      project: before?.project ?? (typeof data.project === 'string' ? data.project : null),
      status: typeof data.status === 'string' ? data.status : (before?.status ?? null),
    })
  }
  return rows
}

/**
 * The requests this session may offer, newest first: still `pending`, for this project (by folder, in either
 * spelling) or for none, a command the band can show, and asked within REQUEST_MAX_AGE_MS.
 */
export const pendingRequests = (text: string | null, root: string | null, nowMs: number): NfAppRequest[] => {
  const out: NfAppRequest[] = []
  for (const row of foldRequests(text).values()) {
    if (row.status !== 'pending' || row.command === null || !isOfferable(row.command)) continue
    if (row.project !== null && (root === null || folderKey(row.project) !== folderKey(root))) continue
    const at = Date.parse(row.at ?? '')
    if (Number.isNaN(at) || nowMs - at > REQUEST_MAX_AGE_MS || at - nowMs > REQUEST_MAX_AGE_MS) continue
    out.push({ id: row.id, at, command: row.command, project: row.project })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** The request the band offers: the newest one not yet taken or dismissed here; and how many more wait. */
export const offeredRequest = (pending: readonly NfAppRequest[], handled: readonly string[]): { request: NfAppRequest | null; more: number } => {
  const open = pending.filter(request => !handled.includes(request.id))
  return { request: open[0] ?? null, more: Math.max(0, open.length - 1) }
}

/** A request runs here on its own only while it is this fresh: an older one is offered on the band. */
export const AUTO_MAX_AGE_MS = 10 * 60 * 1000

/**
 * The requests the app sends for the person's own question or task, which run in this session on their own (with
 * `app_requests: run`): a question asked in the app or aloud (`/neuroflow:app --ask {thread}`) and a project task
 * given to the session (`/neuroflow:tasks --agent {slug}`). Each only names a thread or a task the command reads; any
 * other command is offered on the band.
 */
export const isAutoCommand = (command: string): boolean =>
  /^\/neuroflow:app --ask t-[a-z0-9-]{1,80}$/.test(command) || /^\/neuroflow:tasks --agent [a-z0-9][a-z0-9-]{0,99}$/.test(command)

/**
 * The request this session runs now: the oldest one for this very project (a window opened outside a project names
 * none, and is offered instead), an auto command, asked within AUTO_MAX_AGE_MS, not yet handled here.
 */
export const autoRequest = (pending: readonly NfAppRequest[], handled: readonly string[], root: string | null, nowMs: number): NfAppRequest | null => {
  if (root === null) return null
  const ready = pending.filter(request => !handled.includes(request.id) && isAutoCommand(request.command)
    && request.project !== null && folderKey(request.project) === folderKey(root) && nowMs - request.at <= AUTO_MAX_AGE_MS)
  return ready.sort((a, b) => a.at - b.at)[0] ?? null
}

/** The band's item for a request: `app asks: {command}` (the band's mark ◌ goes before it), `(+N)` when more wait. */
export const requestText = (request: NfAppRequest, more: number): string => `app asks: ${request.command}${more > 0 ? ` (+${more})` : ''}`

// ── the heartbeat: which projects have a live session ───────────────────────────────────────────

/** The app reads a heartbeat as a live session while it is younger than this (app_area_ai.py SESSION_FRESH). */
export const SESSION_FRESH_MS = 30_000
/** How long app.py session-end may take at session end. */
export const SESSION_END_TIMEOUT_MS = 3_000

/** A session id the heartbeat's file may be named after (app_server.py SESSION_ID_RE). */
export const isSessionId = (id: string): boolean => /^[A-Za-z0-9_-]{1,100}$/.test(id)

/** ~/.neuroflow/app/sessions/{session}.json under the home folder. */
export const heartbeatPath = (home: string, session: string): string => join(toSlash(home), `.neuroflow/app/sessions/${session}.json`)

/**
 * The heartbeat's text: `{session, cwd, at, version}`, `at` an ISO time. The app reads the project from `cwd` (the
 * session's working folder, walking up as every command does) and answers only with the project's card id.
 */
export const heartbeatText = (session: string, cwd: string, nowMs: number, version: string | null): string =>
  `${JSON.stringify({ session, cwd: toSlash(cwd), at: new Date(nowMs).toISOString(), version })}\n`

/** app.py's arguments that remove this session's heartbeat when the session ends. */
export const sessionEndArgs = (home: string, session: string): string[] => ['session-end', '--session', session, '--home', home, '--json']

/** The status line the mod appends when the person takes or dismisses a request: the request's new last line. */
export const statusLine = (id: string, status: 'taken' | 'dismissed', nowMs: number): string =>
  JSON.stringify({ id, at: new Date(nowMs).toISOString(), status, by: 'mod' })

/**
 * Records the request's new status through `app.py mark` (with `ifPending`, only while no session has settled it:
 * 'present' then means another session or the app got there first), which appends one line to requests.jsonl under the lock the
 * server's own appends take: the file system API here has no append, and a read-and-rewrite could drop a request the
 * app adds at the same moment. 'present' means the request is no longer in the file (compacted away). Never throws;
 * 'failed' when the script could not run or write.
 */
export const markRequest = async (io: NfIo, home: string, id: string, status: 'taken' | 'dismissed', ifPending = false): Promise<'written' | 'present' | 'failed'> => {
  try {
    const run = await runScript(io, APP_SCRIPT, ['mark', '--id', id, '--status', status, '--by', 'mod', ...(ifPending ? ['--if-pending'] : []), '--home', home, '--json'],
      { timeoutMs: APP_TIMEOUT_MS.mark })
    return run.exitCode === 0 ? 'written' : run.exitCode === 1 ? 'present' : 'failed'
  } catch {
    return 'failed'
  }
}

