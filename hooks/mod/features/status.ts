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
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfNews, NfSnapshot } from '../../../types'
import type { NfIo } from '../lib/io'
import type { NfOptions } from '../lib/options'
import { mayWrite } from '../lib/options'
import { parseJson, runScript } from '../lib/scripts'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const degradedAtom = atom({ plugin: 'neuroflow', key: 'degraded' } as const, [])
const newsAtom = atom({ plugin: 'neuroflow', key: 'news' } as const, null)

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

export const registerStatus = (on: On, opts: NfOptions): void => {
  // As an interactive session starts: is the what's-new notice due? Not awaited, so the first prompt never waits.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    await update($, newsAtom, () => null)
    void loadNews($, opts).catch(() => undefined)
    return result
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
