// Status — the exception-only status line (M063), the doctor (M063, G119, G210) and the what's-new notice.
//  - The status line under the prompt says something only when something needs attention:
//    an expired approval, a date within 3 days, a marker not set by a person, a config the mod cannot
//    read, a feature that could not run. scope.ts shows it after every snapshot refresh.
//  - /neuroflow:doctor is answered in code when the mod is live (which itself proves the module
//    loaded) and runs the same portable checks the prose fallback runs: skills/neuroflow-core/scripts/doctor.py.
//  - The what's-new notice (neuroflow-core → Command lifecycle, step 3): as an interactive session starts in a project,
//    news.py --state says whether it is due, and the band (views.tsx) shows its line until /neuroflow:news runs or the
//    window ends. news.py is the one home of the rule; with runtime on it also records news_seen or news_since
//    (--write), and the prose step records them otherwise.
//  - The update notice (neuroflow-core → Command lifecycle, step 3): as an interactive session starts in a project,
//    plugin_update.py says whether a newer neuroflow is published, and the band (views.tsx) offers it on `u`. A
//    moment after the start — never inside it, where $.command.run rejects — an update the person said yes to that
//    is now loaded starts /neuroflow:migrate in the project where they said it (lib/update.ts), and so does
//    auto_migrate in ~/.neuroflow/user.yaml for a project on an older neuroflow when no neuroflow command runs yet:
//    once per project and session, the migrate's plan and every yes as always.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfNews, NfSnapshot } from '../../../types'
import type { NfIo } from '../lib/io'
import type { NfOptions } from '../lib/options'
import { mayWrite } from '../lib/options'
import { fold } from '../lib/paths'
import { versionNotice } from '../lib/project'
import { parseJson, runScript } from '../lib/scripts'
import {
  AFTER_START_MS,
  CHECK_TIMEOUT_MS,
  MIGRATE_COMMAND,
  UPDATE_PENDING,
  UPDATE_SCRIPT,
  UPDATE_TOAST,
  UPDATE_UNAVAILABLE,
  asPending,
  pendingAction,
  pendingIn,
  projectBehind,
  readUserYaml,
  runningVersion,
  shownNotice,
  updateFromCheck,
  userKeyOn,
} from '../lib/update'
import type { UpdateCheck } from '../lib/update'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const degradedAtom = atom({ plugin: 'neuroflow', key: 'degraded' } as const, [])
const newsAtom = atom({ plugin: 'neuroflow', key: 'news' } as const, null)
const updateAtom = atom({ plugin: 'neuroflow', key: 'update' } as const, null)
const autoMigratedAtom = atom({ plugin: 'neuroflow', key: 'autoMigrated' } as const, [])
const snapshotAtom = atom({ plugin: 'neuroflow', key: 'snapshot' } as const, null)
const activeCommandAtom = atom({ plugin: 'neuroflow', key: 'activeCommand' } as const, null)

export const NEWS_SCRIPT = 'skills/neuroflow-core/scripts/news.py'
export const NEWS_COMMAND = 'neuroflow:news'

/** What `news.py --state --json` prints, as far as the band reads it. */
export type NewsState = { state?: unknown; due?: unknown; running?: unknown; line?: unknown; window?: { until_epoch_ms?: unknown } | null }

/** The band's notice from news.py's state; null when none is due or the output is not the script's. */
export const newsFromState = (state: NewsState | null): NfNews | null => {
  if (state === null || state.due !== true || typeof state.running !== 'string' || typeof state.line !== 'string') return null
  const until = state.window?.until_epoch_ms
  return { version: state.running, line: state.line, until: typeof until === 'number' && Number.isFinite(until) ? until : null }
}

/** news.py's arguments: --write only where the mod may write (runtime on); --project for a project behind. */
export const newsArgs = (root: string | null, write: boolean): string[] => ['--state', '--json', ...(write ? ['--write'] : []), ...(root !== null ? ['--project', root] : [])]

/** Whether the notice still shows at `nowMs`: due, and its window not over. */
export const newsShows = (news: NfNews | null, nowMs: number): news is NfNews => news !== null && (news.until === null || nowMs < news.until)

/** The Claude Code version the mod was last tested on; older builds may lack parts of the API. */
export const VERSION_FLOOR = '2.1.292'

const when = (days: number): string => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`)

/** The status line text, or undefined when nothing needs attention. At most three items. */
export const statusLine = (snap: NfSnapshot, degraded: readonly string[], alerts: readonly string[] = []): string | undefined => {
  // Alerts features raised this session (a frozen file changed, a citation stopped resolving…) come first.
  const items: string[] = [...alerts]
  if (snap.ethics !== null && (snap.ethics.status === 'expired' || snap.ethics.status === 'withdrawn')) items.push(`⚠ ethics ${snap.ethics.status}`)
  const urgent = snap.deadlines.filter(deadline => deadline.daysLeft <= 3)
  const first = urgent[0]
  if (first !== undefined) items.push(`⚠ ${first.what} ${when(first.daysLeft)}${urgent.length > 1 ? ` (+${urgent.length - 1})` : ''}`)
  const ethicsSoon = snap.deadlines.find(deadline => /ethic/i.test(deadline.what) && deadline.daysLeft > 3 && deadline.daysLeft <= 14)
  if (ethicsSoon !== undefined) items.push(`▸ ethics approval expires ${when(ethicsSoon.daysLeft)}`)
  if (snap.prereg?.status === 'frozen' && snap.prereg.setBy !== 'person') items.push('? prereg marker not set by a person')
  if (snap.problems.length > 0) items.push(`! ${snap.problems.length === 1 ? 'config needs attention' : `${snap.problems.length} config problems`} — /neuroflow:doctor`)
  if (degraded.length > 0) items.push(`! mod: ${degraded.length} feature(s) degraded — /neuroflow:doctor`)
  // The engine names the plugin before its status entry, so the text carries no 'neuroflow:' of its own.
  return items.length === 0 ? undefined : items.slice(0, 3).join(' · ')
}

export type DoctorCheck = { id: string; status: 'ok' | 'info' | 'warn' | 'fail'; message: string }

/** The doctor's line for nf_check.py's counts, or null when the checker did not answer. */
export const projectCheckLine = (report: { summary?: Record<string, number> } | null): DoctorCheck | null => {
  const s = report?.summary
  if (!s) return null
  const errors = s.error ?? 0
  const warnings = s.warn ?? 0
  if (errors + warnings === 0) return { id: 'nf-check', status: 'ok', message: 'project memory checks: no errors or warnings' }
  return {
    id: 'nf-check',
    status: errors > 0 ? 'fail' : 'warn',
    message: `project memory checks: ${errors} error(s), ${warnings} warning(s) — /neuroflow:sentinel shows them`,
  }
}
export type DoctorReport = { checks: DoctorCheck[] }

const GLYPH: Record<DoctorCheck['status'], string> = { ok: '✔', info: '·', warn: '⚠', fail: '✖' }

/** Compares dotted versions ("2.1.292" ≥ "2.1.30"). */
export const atLeast = (version: string, floor: string): boolean => {
  const a = version.split(/[.-]/).map(part => Number.parseInt(part, 10) || 0)
  const b = floor.split(/[.-]/).map(part => Number.parseInt(part, 10) || 0)
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return true
}

/** The doctor's report as text: the mod's own facts first, then the portable checks. */
export const doctorText = (modLines: readonly DoctorCheck[], report: DoctorReport | null, scriptError: string | null): string => {
  const checks = [...modLines, ...(report?.checks ?? [])]
  if (report === null) checks.push({ id: 'checks', status: 'warn', message: `portable checks did not run: ${scriptError ?? 'no output'}` })
  const worst = checks.some(check => check.status === 'fail') ? 'problems found' : checks.some(check => check.status === 'warn') ? 'some warnings' : 'all good'
  return [`neuroflow doctor — ${worst}`, ...checks.map(check => `${GLYPH[check.status]} ${check.message}`)].join('\n')
}

const ioOf = ($: EngineInterface): NfIo => ({
  read: path => $.fs.read(path).then(text => (typeof text === 'string' ? text : null), () => null),
  exists: path => $.fs.exists(path).catch(() => false),
  list: path => $.fs.list(path).then(entries => entries.map(entry => ({ name: entry.name, isDir: entry.kind === 'dir' || String(entry.kind) === 'directory' })), () => []),
  write: (path, text) => $.fs.write(path, text),
  home: async () => (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')),
  now: () => $.clock.now(),
  run: (argv, init) => $.process.run(argv, init),
  pluginRoot: $.plugin.root,
})

/** Asks news.py whether the what's-new notice is due; only where the band could show it. Never throws. */
const loadNews = async ($: EngineInterface, opts: NfOptions): Promise<void> => {
  const scope = await read($, scopeAtom)
  if (!scope?.isActive || scope.isHeadless || opts.band === 'off') return
  const run = await runScript(ioOf($), NEWS_SCRIPT, newsArgs(scope.root, mayWrite(opts)), { cwd: scope.root ?? undefined, timeoutMs: 20_000 })
  // Exit 1 is "due"; the JSON says it either way, and anything else leaves the band without the notice.
  await update($, newsAtom, () => newsFromState(parseJson<NewsState>(run.stdout)))
}

/** Records that the mod started (or found running) /neuroflow:migrate for the project at `root` this session. */
const markMigrated = async ($: EngineInterface, root: string): Promise<void> => {
  const key = fold(root)
  await update($, autoMigratedAtom, list => (list.includes(key) ? list : [...list, key].slice(-50)))
}

/**
 * Starts /neuroflow:migrate from code, for the project at `root`: recorded first (autoMigrated), so neither the
 * pending update nor auto_migrate starts it there again this session; the toast says why before it runs. A run the
 * engine refuses is left to the person, with a toast: nobody pressed a key for this start, so nothing goes into
 * the prompt box, where they may be typing.
 */
const startMigrate = async ($: EngineInterface, root: string, toast: string): Promise<void> => {
  await markMigrated($, root)
  $.ui.toast(toast)
  const ran = await $.command.run({ command: MIGRATE_COMMAND, args: '' }).then(
    () => true,
    () => false,
  )
  if (!ran) $.ui.toast(UPDATE_TOAST.migrateFallback)
}

/**
 * A moment after an interactive start (or a reload): an update the person said yes to in this project, whose
 * version now runs, starts /neuroflow:migrate; else, with auto_migrate on, a project on an older neuroflow does —
 * once per project and session. Never while /neuroflow:setup or a quiet command runs, and auto_migrate never while
 * any neuroflow command runs: that command's own prose runs Automatic migrate (neuroflow-core → Command lifecycle,
 * step 3), or it is /neuroflow:migrate itself, so the project counts as done for the session. Never throws.
 */
const afterStart = async ($: EngineInterface): Promise<void> => {
  const scope = await read($, scopeAtom)
  if (!scope?.isActive || scope.isHeadless || scope.root === null) return
  const root = scope.root
  const active = await read($, activeCommandAtom)
  const held = active !== null && (active.name === 'setup' || active.lifecycle === 'quiet')
  const io = ioOf($)
  const running = await runningVersion(io)
  const pending = asPending(await $.store.get(UPDATE_PENDING).catch(() => undefined))
  // An update said yes to in another project is left for that project (the 24-hour rule forgets it).
  if (running !== null && pendingIn(pending, root) && pendingAction(pending, running, await $.clock.now()) === 'migrate') {
    // Kept for the next start while /neuroflow:setup or a quiet command runs.
    if (held) return
    await $.store.set(UPDATE_PENDING, null)
    // The person runs it already: nothing to start, and auto_migrate leaves the project alone this session.
    if (active?.name === 'migrate') await markMigrated($, root)
    else await startMigrate($, root, UPDATE_TOAST.loaded(running))
    return
  }
  if (held) return
  if (active !== null) {
    await markMigrated($, root)
    return
  }
  if ((await read($, autoMigratedAtom)).includes(fold(root))) return
  if (!userKeyOn(await readUserYaml(io), 'auto_migrate')) return
  const snap = await read($, snapshotAtom)
  const behind = snap !== null && fold(snap.root) === fold(root) ? versionNotice(snap) !== null : await projectBehind(io, root, running)
  if (behind) await startMigrate($, root, UPDATE_TOAST.auto)
}

/**
 * As an interactive session starts in a project (or the plugins reload): a pending update's next step, and the
 * update notice from plugin_update.py where the band could show it. The delayed start (afterStart) is queued only
 * when it has something to do: a pending update to migrate in this project, or auto_migrate on. Never throws.
 */
const loadUpdate = async ($: EngineInterface, opts: NfOptions): Promise<void> => {
  const scope = await read($, scopeAtom)
  if (!scope?.isActive || scope.isHeadless || scope.root === null) return
  const io = ioOf($)
  const running = await runningVersion(io)
  const pending = asPending(await $.store.get(UPDATE_PENDING).catch(() => undefined))
  const action = pendingAction(pending, running, await $.clock.now())
  if (action === 'clear') await $.store.set(UPDATE_PENDING, null).catch(() => undefined)
  if ((action === 'migrate' && pendingIn(pending, scope.root)) || userKeyOn(await readUserYaml(io), 'auto_migrate')) {
    $.clock.after(AFTER_START_MS, () => {
      void afterStart($).catch(() => undefined)
    })
  }
  // Installed, not loaded yet: the band offers u for /reload-plugins instead of asking GitHub again — in any
  // project, since the reload loads it for the whole session.
  if (action === 'keep' && pending?.step === 'reload' && running !== null) {
    await update($, updateAtom, () => ({ step: 'installed' as const, running, to: pending.to }))
    return
  }
  if (opts.band === 'off') return
  const run = await runScript(io, UPDATE_SCRIPT, ['--json'], { timeoutMs: CHECK_TIMEOUT_MS })
  // Exit 1 is "newer", 0 and 2 say nothing; the JSON says it either way. A version the marketplace did not offer
  // when the person said yes to it is not offered again (a still newer one is).
  const unavailable = await $.store.get(UPDATE_UNAVAILABLE).catch(() => undefined)
  const notice = shownNotice(updateFromCheck(parseJson<UpdateCheck>(run.stdout)), unavailable)
  // A press in this module while the check ran (`updating`, `installed`) keeps its own line.
  await update($, updateAtom, current => (current !== null && current.step !== 'notice' ? current : notice))
}

export const registerStatus = (on: On, opts: NfOptions): void => {
  // As an interactive session starts: is the what's-new notice due? Not awaited, so the first prompt never waits.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    await update($, newsAtom, () => null)
    void loadNews($, opts).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  // As an interactive session starts (or the plugins reload): the update notice, a pending update, auto_migrate.
  // Not awaited, so the first prompt never waits. A start means a fresh load of the module: no install of an
  // earlier load (applyUpdate) can still end, so the line starts empty — an `updating` would never go — and
  // loadUpdate builds it again (`installed` from a pending reload, else the check's notice).
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    await update($, updateAtom, () => null)
    void loadUpdate($, opts).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  // /neuroflow:migrate the person (or the model) runs: the project counts as migrated for this session, so neither
  // auto_migrate nor a later reload starts it again here. The mod's own starts record it themselves (startMigrate).
  on('command.run', { command: 'neuroflow:migrate' }, async ($, e, next) => {
    const scope = await read($, scopeAtom)
    if (scope?.root !== null && scope?.root !== undefined) await markMigrated($, scope.root)
    return next(e)
  }).catch(($, e, next) => next(e))

  // /neuroflow:news ends the notice: the band drops it now, and the command's prose records news_seen for later sessions.
  on('command.run', { command: 'neuroflow:news' }, async ($, e, next) => {
    await update($, newsAtom, () => null)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'neuroflow:doctor' }, async ($, e, next) => {
    const scope = await read($, scopeAtom)
    if (scope === null) return next(e)
    const version = (await $.session.version()).version
    const degraded = await read($, degradedAtom)
    const modLines: DoctorCheck[] = [
      { id: 'mod', status: 'ok', message: `neuroflow mod is live — runtime ${opts.runtime}, guards ${opts.guards}, band ${opts.band}` },
      atLeast(version, VERSION_FLOOR)
        ? { id: 'claude-code', status: 'ok', message: `Claude Code ${version} (mod tested from ${VERSION_FLOOR})` }
        : { id: 'claude-code', status: 'warn', message: `Claude Code ${version} is older than ${VERSION_FLOOR}; update it, or set the mod's runtime to off` },
      scope.isActive
        ? { id: 'scope', status: 'ok', message: `project: ${scope.root}` }
        : { id: 'scope', status: 'info', message: `the mod is idle here: ${scope.reason}` },
      ...degraded.map(feature => ({ id: `degraded-${feature}`, status: 'warn' as const, message: `mod feature could not run: ${feature}` })),
    ]
    // The decision drafter's keep rate stays visible (G202: a drafter nobody keeps should be switched off).
    const kept = Number(await $.store.get('drafter.kept')) || 0
    const dropped = Number(await $.store.get('drafter.dropped')) || 0
    if (kept + dropped > 0) modLines.push({ id: 'drafter', status: 'info', message: `decision drafter: ${kept} of ${kept + dropped} drafts kept` })
    const target = scope.root ?? (await $.session.cwd())
    const run = await runScript(ioOf($), 'skills/neuroflow-core/scripts/doctor.py', ['--json', '--project', target], { timeoutMs: 60_000 })
    const report = parseJson<DoctorReport>(run.stdout)
    // M041: the project checker's counts (the full report is /neuroflow:sentinel); without PII scan, it is quick.
    if (scope.isActive && scope.root !== null) {
      const checked = await runScript(ioOf($), 'skills/neuroflow-core/scripts/nf_check.py', ['--json', '--no-pii', '--project', scope.root], { timeoutMs: 60_000 })
      const line = projectCheckLine(parseJson<{ summary?: Record<string, number> }>(checked.stdout))
      if (line !== null) modLines.push(line)
    }
    return { text: doctorText(modLines, report, report === null ? (run.stderr.trim().split('\n').pop() ?? null) : null) }
  }).catch(($, e, next) => next(e))
}
