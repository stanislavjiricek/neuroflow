// glia — the background service's state above the prompt and in its pane (neuroflow-core → glia; lib/glia.ts holds
// the rows).
//  - an interactive session that starts in a project with .neuroflow/glia/local/status.json gets a card above the
//    prompt: since the last visit (done, failed, cost), the running job, the queue, the rules and the limits, with the
//    variants first (not running on this machine, a rule changed and paused, the login expiring, runs on another
//    host). The card closes when the person sends a prompt.
//  - while a job runs, one line above the band; a toast when a job fails while the session is open; and a warning
//    when the person edits (Write, Edit) a file that job processes — its input or its recipe's script.
//  - the card and the band read that one file, re-read every POLL_MS and when a turn ends.
//  - /neuroflow:glia with no flags opens the nf-glia pane: RULES (on or off, state, watch and pattern or schedule,
//    recipe, limits), QUEUE, RECENT jobs (time, file, result, duration; Enter shows one with its log's last lines),
//    LIMITS in numbers — from `glia.py status --since-seen --json`, as the prose's status runs it, and rules.json.
//    Pause or resume, approve and logs are Enter on their buttons, each only putting the /neuroflow:glia command in
//    the prompt for the person to send: the mod never runs a job, approves, pauses or resumes a rule, or writes a glia
//    file. Without the mod, /neuroflow:glia says the same in prose.
// Registered before the views, so its band hook sits outside theirs and draws its rows above the band's own.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfGliaPane, NfGliaStatus } from '../../../types'
import {
  GLIA_SCRIPT,
  POLL_MS,
  RULES_FILE,
  STATUS_FILE,
  editWarningLine,
  failureToast,
  gliaBandLine,
  gliaCard,
  isAlive,
  jobDetail,
  jobRow,
  limitRow,
  logTail,
  newFailures,
  parseGliaPane,
  parseGliaStatus,
  parseRuleDefs,
  queueRow,
  ruleRow,
  runsElsewhere,
  touchesJob,
} from '../lib/glia'
import type { GliaRow, GliaTone } from '../lib/glia'
import type { NfIo } from '../lib/io'
import { NAV, isPastTypeThrough, lineNeighbour, paneRows, unfocusedHint } from '../lib/keys'
import { MARK, fit, isCompact, measuredRows, paneColumns, rememberViewport, rule, widthClass } from '../lib/layout'
import type { NfOptions } from '../lib/options'
import { join, relativeTo, resolveFrom } from '../lib/paths'
import { runScript } from '../lib/scripts'
import { TURN_ENDS } from '../lib/matchers'
import { isQuiet } from './scope'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const activeCommandAtom = atom({ plugin: 'neuroflow', key: 'activeCommand' } as const, null)
const quietAtom = atom({ plugin: 'neuroflow', key: 'quietSince' } as const, null)
const gliaAtom = atom({ plugin: 'neuroflow', key: 'glia' } as const, null)
const paneAtom = atom({ plugin: 'neuroflow', key: 'gliaPane' } as const, null)
const openedAtAtom = atom({ plugin: 'neuroflow', key: 'openedAt' } as const, {})
const keyAtAtom = atom({ plugin: 'neuroflow', key: 'keyAt' } as const, {})

export const GLIA_PANE = 'nf-glia'

/** $.store key: when the person last saw this project's glia card (ms), across sessions. */
export const visitKey = (root: string): string => `glia.visit:${root.replace(/\\/g, '/').toLowerCase()}`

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

const readStatus = async ($: EngineInterface, root: string): Promise<NfGliaStatus | null> =>
  parseGliaStatus(await $.fs.read(join(root, STATUS_FILE)).then(text => (typeof text === 'string' ? text : null), () => null))

const isSilent = async ($: EngineInterface): Promise<boolean> =>
  (await read($, activeCommandAtom))?.lifecycle === 'quiet' || isQuiet(await read($, quietAtom), await $.clock.now())

/** The edit warning lasts while the job it names runs. */
const stillRunning = (status: NfGliaStatus, job: string): boolean => status.running !== null && (status.running.job ?? status.running.unit) === job

/** Re-reads status.json; toasts each run that failed since the session started watching, once. */
const refresh = async ($: EngineInterface): Promise<void> => {
  const scope = await read($, scopeAtom)
  const view = await read($, gliaAtom)
  if (!scope?.isActive || scope.root === null || view === null) return
  const status = await readStatus($, scope.root)
  if (status === null) return
  const fresh = newFailures(status, view.watchingSince, view.toasted)
  if (!scope.isHeadless && !(await isSilent($))) for (const run of fresh) $.ui.toast(failureToast(run))
  await update($, gliaAtom, current =>
    current === null
      ? null
      : {
          ...current,
          status,
          toasted: [...current.toasted, ...fresh.map(run => run.job)].slice(-100),
          editWarning: current.editWarning && stillRunning(status, current.editWarning.job) ? current.editWarning : null,
        },
  )
}

/** Re-reads status.json every POLL_MS while the session stays in the same glia project. */
const poll = ($: EngineInterface, root: string): void => {
  $.clock.after(POLL_MS, () => {
    void (async () => {
      const scope = await read($, scopeAtom)
      if (scope?.root !== root || (await read($, gliaAtom)) === null) return
      await refresh($).catch(() => undefined)
      poll($, root)
    })().catch(() => undefined)
  })
}

const toneProps = (tone: GliaTone): Record<string, unknown> =>
  tone === 'text' ? {} : tone === 'dim' ? { dimColor: true } : { color: tone }

// ── the pane ────────────────────────────────────────────────────────────────────────────────────

const isPersonThere = async ($: EngineInterface): Promise<boolean> => (await $.session.surfaces()).length > 0

/**
 * Asks glia.py for the project's status (`--since-seen` when the pane opens, as the prose's status does: the runs since
 * the person last looked, then marked seen) and reads rules.json beside it. Null when there is no glia status here.
 */
const loadPane = async ($: EngineInterface, root: string, sinceSeen: boolean): Promise<NfGliaPane | null> => {
  const io = ioOf($)
  const run = await runScript(io, GLIA_SCRIPT, ['status', ...(sinceSeen ? ['--since-seen'] : []), '--project', root, '--json'], { cwd: root, timeoutMs: 30_000 })
  if (run.exitCode !== 0 && run.exitCode !== 1) return null
  return parseGliaPane(run.stdout, await io.read(join(root, RULES_FILE)), await $.clock.now())
}

/** Reads the pane's data again (r); the card and the band follow the status it brought. */
const rereadPane = async ($: EngineInterface): Promise<void> => {
  const scope = await read($, scopeAtom)
  if (scope?.root === null || scope === null) return
  const pane = await loadPane($, scope.root, false)
  if (pane === null) return
  await update($, paneAtom, current => (current === null ? pane : { ...pane, detail: current.detail, at: current.at }))
  await update($, gliaAtom, view => (view === null ? null : { ...view, status: pane.status }))
}

/** Enter on a recent job: its details, and the last lines of its log (glia.py logs). */
const showJob = async ($: EngineInterface, job: string): Promise<void> => {
  await update($, paneAtom, pane => (pane === null ? null : { ...pane, detail: { job, log: null } }))
  const root = (await read($, scopeAtom))?.root
  if (!root || job === '') return
  const run = await runScript(ioOf($), GLIA_SCRIPT, ['logs', job, '--project', root, '--json'], { cwd: root, timeoutMs: 20_000 })
  const log = run.exitCode === 0 ? logTail(run.stdout) : null
  await update($, paneAtom, pane => (pane === null || pane.detail?.job !== job ? pane : { ...pane, detail: { job, log: log ?? [] } }))
}

const markOpened = async ($: EngineInterface): Promise<void> => {
  const now = await $.clock.now()
  await update($, openedAtAtom, opened => ({ ...opened, [GLIA_PANE]: now }))
}

const noteKey = async ($: EngineInterface): Promise<void> => {
  const now = await $.clock.now()
  await update($, keyAtAtom, keys => ({ ...keys, [GLIA_PANE]: now }))
}

/** j, k, r, q, x and a job's row: dropped while typed through the pane's open (lib/keys.ts). */
const act =
  ($: EngineInterface, run: () => unknown) =>
  async (): Promise<void> => {
    const now = await $.clock.now()
    const opened = (await read($, openedAtAtom))[GLIA_PANE]
    await noteKey($)
    if (!isPastTypeThrough(now, opened)) return
    await run()
  }

/** pause, resume, approve and logs, Enter on their buttons: also dropped right after another key of the pane. */
const actOn =
  ($: EngineInterface, run: () => unknown) =>
  async (): Promise<void> => {
    const now = await $.clock.now()
    const opened = (await read($, openedAtAtom))[GLIA_PANE]
    const last = (await read($, keyAtAtom))[GLIA_PANE]
    await noteKey($)
    if (!isPastTypeThrough(now, opened, last)) return
    await run()
  }

/** j and k: the ring to the next or previous recent job. */
const stepJob = async ($: EngineInterface, keys: readonly string[], step: 1 | -1): Promise<void> => {
  const pane = await read($, paneAtom)
  const to = lineNeighbour(keys, pane?.at ?? null, step)
  if (to === null) return
  await update($, paneAtom, current => (current === null ? null : { ...current, at: to }))
  await $.ui.focus({ requestId: GLIA_PANE, key: to }).catch(() => undefined)
}

/** A /neuroflow:glia command in the prompt for the person to send: it pauses, resumes, approves or lists, in prose. */
const fillCommand = async ($: EngineInterface, args: string): Promise<void> => {
  const text = `/neuroflow:glia ${args}`
  const filled = await $.prompt.fill({ text }).then(
    result => result.isFilled,
    () => false,
  )
  $.ui.toast(filled ? `neuroflow: ${text} is in the prompt — Esc, then Enter runs it` : `neuroflow: type ${text}`)
}

export const registerGlia = (on: On, opts: NfOptions): void => {
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    const scope = await read($, scopeAtom)
    const status = scope?.isActive && scope.root !== null && !scope.isHeadless ? await readStatus($, scope.root) : null
    if (scope?.root === null || scope === null || status === null) {
      await update($, gliaAtom, () => null)
      return result
    }
    const now = await $.clock.now()
    const key = visitKey(scope.root)
    const visited = Number(await $.store.get(key).catch(() => 0)) || 0
    await $.store.set(key, now).catch(() => undefined)
    const since = Math.max(visited, status.seenAt ?? 0)
    await update($, gliaAtom, () => ({ status, card: true, since: since > 0 ? since : null, watchingSince: now, toasted: [], editWarning: null }))
    poll($, scope.root)
    return result
  }).catch(($, e, next) => next(e))

  // The card has said its piece once the person writes to the model.
  on('prompt.submit', { origin: { kind: /^(composer|bridge)$/ } }, async ($, e, next) => {
    if ((await read($, gliaAtom))?.card === true) await update($, gliaAtom, view => (view === null ? null : { ...view, card: false }))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', { reason: TURN_ENDS }, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) await refresh($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  // An edit of what the running job processes — its input file or folder, or its recipe's script — is warned about on
  // the band while that job runs (the job may read one version, or both). The edit itself goes ahead.
  on('tool.call', { tool: /^(Write|Edit|MultiEdit|NotebookEdit)$/ }, async ($, e, next) => {
    const scope = await read($, scopeAtom)
    const view = await read($, gliaAtom)
    if (!scope?.isActive || scope.root === null || view === null) return next(e)
    const input = e as unknown as { file_path?: string; notebook_path?: string }
    const path = input.file_path ?? input.notebook_path
    const status = (await readStatus($, scope.root)) ?? view.status
    const running = status.running
    if (path === undefined || running === null) return next(e)
    const rel = relativeTo(resolveFrom(await $.session.cwd(), path), scope.root)
    const script = parseRuleDefs(await ioOf($).read(join(scope.root, RULES_FILE)))[running.rule]?.script ?? null
    if (rel !== null && touchesJob(rel, running, script)) {
      await update($, gliaAtom, current => (current === null ? null : { ...current, status, editWarning: { file: rel, rule: running.rule, job: running.job ?? running.unit } }))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (opts.band === 'off' || e.props.hasSurvey) return next(e)
    const view = await read($, gliaAtom)
    const scope = await read($, scopeAtom)
    if (view === null || !scope?.isActive || scope.isHeadless || (await isSilent($))) return next(e)
    const now = await $.clock.now()
    const columns = e.props.bodyColumns
    const line = gliaBandLine(view.status, now, columns)
    const warning = view.editWarning ? [editWarningLine(view.editWarning, columns)] : []
    const rows: GliaRow[] = [...warning, ...(view.card ? gliaCard(view.status, now, view.since, columns) : line === null ? [] : [line])]
    if (rows.length === 0) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box flexDirection="column">
        {rows.map((row, at) => (
          <Text key={`nf-glia-${at}`} {...toneProps(row.tone)} wrap="truncate-end">
            {row.text}
          </Text>
        ))}
        {below}
      </Box>
    )
  }).catch(($, e, next) => next(e))

  // /neuroflow:glia with no flags: the pane, from glia.py status; every flag, or no glia status here, runs the prose.
  on('command.run', { command: 'neuroflow:glia' }, async ($, e, next) => {
    const scope = await read($, scopeAtom)
    if (!scope?.isActive || scope.root === null || e.args.trim() !== '' || !(await isPersonThere($))) return next(e)
    const pane = await loadPane($, scope.root, true)
    if (pane === null) return next(e)
    await update($, paneAtom, () => pane)
    await update($, gliaAtom, view => (view === null ? null : { ...view, status: pane.status }))
    await markOpened($)
    await $.ui.open({ id: GLIA_PANE, title: 'glia', focus: true, rows: paneRows('glia', measuredRows()), columns: paneColumns('glia') })
    return { text: 'glia open — j/k walk the recent jobs, Enter shows one, r reads again, q closes; pause, approve and logs put their /neuroflow:glia command in the prompt.' }
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: GLIA_PANE }, async ($, e) => {
    rememberViewport(e.viewport)
    const { Box, Button, Text } = $.ui.resolve(e)
    const pane = await read($, paneAtom)
    if (pane === null) return <Text dimColor>Reading glia's status…</Text>
    const { status } = pane
    const width = e.props.bodyColumns
    const size = widthClass(width)
    const narrow = size === 'narrow'
    const term = e.surface === 'terminal'
    const compact = isCompact(e.viewport?.rows ?? measuredRows())
    const max = compact ? 3 : 5
    const gap = compact ? 0 : 1
    const keysHere = e.surface !== 'terminal' || e.props.isFocused
    const now = await $.clock.now()
    const run = (fn: () => unknown) => act($, fn)
    const runOn = (fn: () => unknown) => actOn($, fn)
    const state = status.stopped ? 'stopped' : status.running !== null ? 'running' : runsElsewhere(status) !== null ? 'watching' : isAlive(status, now) ? 'idle' : 'not running here'
    const label = (text: string, count?: number): JSX.Element => <Text dimColor>{count === undefined ? text : `${text} ${count}`}</Text>
    const more = (count: number): JSX.Element | null => (count > 0 ? <Text dimColor>{`  +${count} more`}</Text> : null)
    const line = (text: string, tone: GliaTone = 'text'): JSX.Element => (
      <Text {...toneProps(tone)} wrap="truncate-end">
        {fit(text, width)}
      </Text>
    )
    const jobs = pane.runs.slice(0, compact ? 4 : 8)
    const jobKeys = jobs.map(job => `nf-glia-job-${job.job}`)
    const detail = pane.detail === null ? null : (pane.runs.find(job => job.job === pane.detail?.job) ?? null)
    const paused = status.paused || status.stopped
    const needsApproval = status.rules.some(item => item.state === 'changed' || item.state === 'unapproved')
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          <Box flexShrink={0}>
            <Text>{`${MARK} glia`}</Text>
          </Box>
          <Box flexShrink={1}>
            <Text dimColor wrap="truncate-end">{`${status.host === null || narrow ? '' : `${status.host} · `}${state}`}</Text>
          </Box>
        </Box>
        {pane.attention.slice(0, compact ? 2 : 4).map(item => line(`⚠ ${item}`, 'warning'))}
        {term ? (
          <Text dimColor wrap="truncate-end">
            {rule(width)}
          </Text>
        ) : null}
        {label('RULES', pane.rules.length)}
        {pane.rules.length === 0 ? line('  none — /neuroflow:glia --add', 'dim') : null}
        {pane.rules.slice(0, max).flatMap(item => {
          const row = ruleRow(item, narrow)
          return [line(row.head, item.on ? 'text' : 'dim'), ...(row.more === '' ? [] : [line(`  ${row.more}`, 'dim')])]
        })}
        {more(pane.rules.length - max)}
        <Box marginTop={gap}>{label('QUEUE', status.queued + status.settling)}</Box>
        {status.running !== null ? line(`↻ running: ${status.running.rule} on ${status.running.unit}`, 'suggestion') : null}
        {pane.queue.length === 0 && status.running === null ? line('  nothing waiting', 'dim') : null}
        {pane.queue.slice(0, max).map(item => line(queueRow(item), 'dim'))}
        {more(pane.queue.length - max)}
        <Box marginTop={gap}>{label('RECENT', pane.runs.length)}</Box>
        {jobs.length === 0 ? line('  no runs yet', 'dim') : null}
        {jobs.map(job => (
          <Button
            key={`nf-glia-job-${job.job}`}
            label={fit(`${pane.detail?.job === job.job ? '▸' : ' '} ${jobRow(job)}`, width)}
            plain
            onPress={run(() => showJob($, job.job))}
          />
        ))}
        {detail !== null ? (
          <Box flexDirection="column" marginTop={gap}>
            {label(`JOB ${detail.job}`)}
            {jobDetail(detail).map(text => line(`  ${text}`, /^error:/.test(text) ? 'error' : 'text'))}
            {pane.detail?.log === null ? line('  reading the log…', 'dim') : (pane.detail?.log ?? []).map(text => line(`  ${text}`, 'dim'))}
          </Box>
        ) : null}
        <Box marginTop={gap}>{label('LIMITS', status.limits.length)}</Box>
        {status.limits.length === 0 ? line('  none set', 'dim') : null}
        {status.limits.slice(0, max).map(limit => line(`  ${limitRow(limit)}`, limit.hit ? 'warning' : 'text'))}
        {more(status.limits.length - max)}
        {term && !compact ? (
          <Text dimColor wrap="truncate-end">
            {rule(width)}
          </Text>
        ) : null}
        {keysHere ? (
          <Box flexDirection={narrow ? 'column' : 'row'} justifyContent="space-between" columnGap={2}>
            <Box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={1}>
              <Button key="nf-glia-pause" label={paused ? 'resume' : 'pause'} plain onPress={runOn(() => fillCommand($, paused ? '--resume' : '--pause'))} />
              {needsApproval ? <Button key="nf-glia-approve" label="approve" plain onPress={runOn(() => fillCommand($, '--approve'))} /> : null}
              <Button key="nf-glia-logs" label="logs" plain onPress={runOn(() => fillCommand($, '--logs'))} />
              {jobKeys.length > 0
                ? [
                    <Button key="nf-glia-down" label="▾" hotkey={NAV.down} plain dimColor onPress={run(() => stepJob($, jobKeys, 1))} />,
                    <Button key="nf-glia-up" label="▴" hotkey={NAV.up} plain dimColor onPress={run(() => stepJob($, jobKeys, -1))} />,
                  ]
                : null}
              {detail !== null ? <Button key="nf-glia-hide" label="hide" hotkey={NAV.cancel} plain dimColor onPress={run(() => update($, paneAtom, current => (current === null ? null : { ...current, detail: null })))} /> : null}
              <Button key="nf-glia-reread" label="reread" hotkey={NAV.reread} plain dimColor onPress={run(() => rereadPane($))} />
              <Button key="nf-glia-close" label="close" hotkey={NAV.close} plain dimColor role="dismiss" onPress={run(() => $.ui.close({ id: GLIA_PANE }))} />
            </Box>
            {term ? (
              <Box flexShrink={0}>
                <Text dimColor>enter: details · esc: prompt</Text>
              </Box>
            ) : null}
          </Box>
        ) : (
          <Text dimColor wrap="truncate-end">
            {unfocusedHint('/neuroflow:glia')}
          </Text>
        )}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
