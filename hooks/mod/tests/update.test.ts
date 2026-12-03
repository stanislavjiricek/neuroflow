// The update notice and the one-key update → reload → migrate chain (neuroflow-core → Command lifecycle, step 3;
// lib/update.ts): plugin_update.py says whether a newer neuroflow is published, the band offers it on `u`, a yes
// installs it through Claude Code, the plugins reload, and /neuroflow:migrate starts with the new version — and
// auto_migrate starts /neuroflow:migrate for a project on an older neuroflow. Every file is fakefs's, the script's
// answers are the test's (process.run beneath the plugin): no network, no real `claude plugin update`.
import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { NfSnapshot, NfUpdate } from '../../../types'
import { bandActions, bandItems, nowRows, updateBandItem } from '../features/views'
import { BAND, VIEW_KEYS } from '../lib/keys'
import { fold } from '../lib/paths'
import {
  AFTER_START_MS,
  APPLY_STALE_MS,
  APPLY_TIMEOUT_MS,
  PENDING_STALE_MS,
  UPDATE_PENDING,
  UPDATE_UNAVAILABLE,
  applyStep,
  asPending,
  pendingAction,
  pendingIn,
  projectBehind,
  shownNotice,
  updateFromCheck,
  updateQuestion,
  userKeyOn,
} from '../lib/update'
import { answerAsks } from './ask'
import type { Dialog } from './ask'
import { buttons, keyProblems, lines } from './drawn'
import { fakeFs, fsKey } from './fakefs'
import type { FakeFs } from './fakefs'
import { memIo } from './memio'
import { must, pause, typed } from './strict'

const NOW = new Date(2026, 11, 3, 10, 0).getTime()
const MIN = 60_000
const HOME = '/home/me'
const PROJECT = '/work/proj'
/** The project as a pending update names it (folded, as the scope root is). */
const ROOT = fold(PROJECT)
const OTHER = '/work/other'
const NOTICE: NfUpdate = { step: 'notice', running: '0.2.36', to: '0.2.37' }
const NOTICE_LINE = 'neuroflow 0.2.37 is out — you run 0.2.36'
const NEWER = { state: 'newer', running: '0.2.36', published: '0.2.37', line: 'neuroflow 0.2.37 is out; you run 0.2.36 — /neuroflow:migrate --update installs it, then reload and migrate.', why: null }
const CURRENT = { state: 'current', running: '0.2.36', published: '0.2.36', line: null, why: null }
const NOT_ON_PATH = 'the claude command is not on PATH — open /plugin → Installed → neuroflow → Update now'

const snapshot = (over: Partial<NfSnapshot> = {}): NfSnapshot => ({
  root: PROJECT,
  nfSchema: 1,
  dialect: 'frontmatter',
  pluginVersion: '0.2.36',
  runningVersion: '0.2.36',
  projectName: 'Oddball',
  phase: 'data-analyze',
  mode: 'critic',
  // The last recommended phase: no next one, so the band and the now tab hold only what a test puts there.
  recommendedPhases: ['data', 'data-analyze'],
  rawRoots: [],
  paperAuto: false,
  ethics: null,
  prereg: null,
  deadlines: [],
  phasesVisited: ['data', 'data-analyze'],
  loops: [],
  meetings: [],
  wellbeingDue: false,
  ethicsNotApplicable: false,
  flowieProfiles: [],
  wikiCapture: null,
  wikiPending: 0,
  problems: [],
  loadedAt: 0,
  ...over,
})

describe('the notice from plugin_update.py', () => {
  test('only state "newer" with both versions makes a notice; current, off, unknown, development and garbage make none', () => {
    expect(updateFromCheck(NEWER)).toEqual(NOTICE)
    // Number by number, never as text: 0.2.10 is newer than 0.2.9.
    expect(updateFromCheck({ ...NEWER, running: '0.2.9', published: '0.2.10' })).toEqual({ step: 'notice', running: '0.2.9', to: '0.2.10' })
    const none: unknown[] = [
      CURRENT,
      { state: 'off', running: '0.2.36', published: null, line: null, why: 'update_check is off in ~/.neuroflow/user.yaml' },
      { state: 'unknown', running: '0.2.36', published: null, line: null, why: 'offline' },
      { state: 'development', running: '0.2.36', published: null, line: null, why: 'a development copy (a git checkout)' },
      null,
      'neuroflow 0.2.37 is out',
      [],
      { state: 'newer' },
      { ...NEWER, published: 'latest' },
      { ...NEWER, running: 7 },
      // "newer" that is not: the band never offers a downgrade.
      { ...NEWER, published: '0.2.35' },
      { ...NEWER, published: '0.2.36' },
    ]
    for (const check of none) expect(updateFromCheck(check as never), JSON.stringify(check)).toBe(null)
  })

  test('the install: failed with its why, reload for a newer installed version, else current', () => {
    expect(applyStep({ outcome: 'failed', running: '0.2.36', installed: null, reload_needed: false, plugin: 'neuroflow@neuroflow', why: NOT_ON_PATH }, '', '0.2.37')).toEqual({ kind: 'failed', why: NOT_ON_PATH })
    expect(applyStep(null, 'Traceback (most recent call last):\r\n  ...\r\nOSError: boom\r\n', '0.2.37')).toEqual({ kind: 'failed', why: 'OSError: boom' })
    expect(applyStep(null, '', '0.2.37')).toEqual({ kind: 'failed', why: 'plugin_update.py gave no answer' })
    expect(applyStep({ outcome: 'surprise' }, '', '0.2.37')).toEqual({ kind: 'failed', why: 'Claude Code could not update it' })
    expect(applyStep({ outcome: 'updated', running: '0.2.36', installed: '0.2.37', reload_needed: true }, '', '0.2.37')).toEqual({ kind: 'reload', to: '0.2.37' })
    // Claude Code's own auto-update installed it already: up to date, and still a reload to load it.
    expect(applyStep({ outcome: 'up_to_date', running: '0.2.36', installed: '0.2.38', reload_needed: true }, '', '0.2.37')).toEqual({ kind: 'reload', to: '0.2.38' })
    expect(applyStep({ outcome: 'updated', running: '0.2.36', installed: null, reload_needed: true }, '', '0.2.37')).toEqual({ kind: 'reload', to: '0.2.37' })
    // Nothing newer installed, and the offered version still not reached: the marketplace does not offer it yet.
    expect(applyStep({ outcome: 'up_to_date', running: '0.2.36', installed: '0.2.36', reload_needed: false }, '', '0.2.37')).toEqual({ kind: 'unavailable', to: '0.2.37' })
    expect(applyStep({ outcome: 'up_to_date', running: '0.2.36', installed: null, reload_needed: false }, '', '0.2.37')).toEqual({ kind: 'unavailable', to: '0.2.37' })
    expect(applyStep({ outcome: 'updated', running: '0.2.9', installed: '0.2.9', reload_needed: false }, '', '0.2.10')).toEqual({ kind: 'unavailable', to: '0.2.10' })
    // Something newer was installed, if not the offered version: it is loaded (the notice comes back for the rest).
    expect(applyStep({ outcome: 'updated', running: '0.2.36', installed: '0.2.37', reload_needed: true }, '', '0.2.38')).toEqual({ kind: 'reload', to: '0.2.37' })
    // The offered version is the one there: migrate now.
    expect(applyStep({ outcome: 'up_to_date', running: '0.2.37', installed: '0.2.37', reload_needed: false }, '', '0.2.37')).toEqual({ kind: 'current' })
    expect(applyStep({ outcome: 'up_to_date', running: '0.2.37', installed: null, reload_needed: false }, '', '0.2.37')).toEqual({ kind: 'current' })
    const long = 'x'.repeat(400)
    const failed = applyStep({ outcome: 'failed', why: long }, '', '0.2.37')
    expect(failed.kind === 'failed' ? failed.why.length : 0).toBe(160)
  })

  test('a pending update: kept, migrated once its version runs, or forgotten when cut off or old', () => {
    const reload = { step: 'reload' as const, from: '0.2.36', to: '0.2.37', at: NOW - MIN }
    expect(asPending(reload)).toEqual(reload)
    for (const value of [null, undefined, 'apply', { ...reload, step: 'done' }, { ...reload, to: 'latest' }, { ...reload, at: 'today' }, { ...reload, at: Number.NaN }]) {
      expect(asPending(value), JSON.stringify(value)).toBe(null)
    }
    expect(pendingAction(null, '0.2.37', NOW)).toBe('none')
    expect(pendingAction(reload, '0.2.37', NOW)).toBe('migrate')
    expect(pendingAction(reload, '0.2.38', NOW)).toBe('migrate')
    expect(pendingAction(reload, '0.2.36', NOW)).toBe('keep')
    expect(pendingAction(reload, null, NOW)).toBe('keep')
    expect(pendingAction({ ...reload, to: '0.2.10' }, '0.2.9', NOW)).toBe('keep')
    expect(pendingAction({ ...reload, at: NOW - PENDING_STALE_MS - 1 }, '0.2.37', NOW)).toBe('clear')
    expect(pendingAction({ ...reload, at: NOW + PENDING_STALE_MS + 1 }, '0.2.37', NOW)).toBe('clear')
    const apply = { ...reload, step: 'apply' as const }
    expect(pendingAction(apply, '0.2.36', NOW)).toBe('keep')
    expect(pendingAction({ ...apply, at: NOW - APPLY_STALE_MS - 1 }, '0.2.36', NOW)).toBe('clear')
    // An install whose module was dropped before it stored the reload, and the version it installed runs now.
    expect(pendingAction(apply, '0.2.37', NOW)).toBe('migrate')
    expect(pendingAction({ ...apply, at: NOW - APPLY_STALE_MS - 1 }, '0.2.38', NOW)).toBe('migrate')
    expect(pendingAction({ ...apply, at: NOW - PENDING_STALE_MS - 1 }, '0.2.37', NOW)).toBe('clear')
    expect(pendingAction(apply, null, NOW)).toBe('keep')
  })

  test('a pending update names the project where the person said yes; one stored without belongs to any project', () => {
    const pending = { step: 'reload' as const, from: '0.2.36', to: '0.2.37', at: NOW, root: PROJECT }
    expect(asPending(pending)).toEqual(pending)
    // An older value, with no root, still parses; a root that is no string is dropped.
    expect(asPending({ ...pending, root: undefined })).toEqual({ step: 'reload', from: '0.2.36', to: '0.2.37', at: NOW })
    expect(asPending({ ...pending, root: 7 })).toEqual({ step: 'reload', from: '0.2.36', to: '0.2.37', at: NOW })
    expect(pendingIn(must(asPending(pending)), PROJECT)).toBe(true)
    expect(pendingIn(must(asPending(pending)), '/work/other')).toBe(false)
    expect(pendingIn(must(asPending({ ...pending, root: undefined })), '/work/other')).toBe(true)
    expect(pendingIn(null, PROJECT)).toBe(false)
    // Folded as the scope root is: a Windows path compares without case.
    expect(pendingIn({ ...pending, root: 'c:/work/proj' }, 'C:\\Work\\Proj')).toBe(true)
  })

  test('a version the marketplace did not offer is not offered again; a newer one is', () => {
    expect(shownNotice(NOTICE, '0.2.37')).toBe(null)
    expect(shownNotice(NOTICE, '0.2.36')).toEqual(NOTICE)
    expect(shownNotice(NOTICE, undefined)).toEqual(NOTICE)
    expect(shownNotice(null, '0.2.37')).toBe(null)
  })

  test('auto_migrate and update_check read from user.yaml: on, yes or true, quoted or not, CRLF or LF; anything else is off', () => {
    for (const text of ['auto_migrate: on\n', 'auto_migrate: "on"  # start it\n', "auto_migrate: 'yes'\r\nname: x\r\n", 'name: x\r\nauto_migrate: TRUE\r\n', '\uFEFFauto_migrate: on', '\uFEFFauto_migrate: on\r\nname: x\r\n']) {
      expect(userKeyOn(text, 'auto_migrate'), JSON.stringify(text)).toBe(true)
    }
    for (const text of [null, '', 'auto_migrate: off\n', 'auto_migrate:\n', 'auto_migrate: maybe\n', 'prefs:\n  auto_migrate: on\n', 'auto_migrate_later: on\n', '# auto_migrate: on\n', 'update_check: on\n']) {
      expect(userKeyOn(text, 'auto_migrate'), JSON.stringify(text)).toBe(false)
    }
    expect(userKeyOn('update_check: off\r\n', 'update_check')).toBe(false)
  })

  test('user.yaml is read with news.py\'s grammar, as the app and plugin_update.py read it', () => {
    // No space before the colon, and a space (or the line's end) after it: news.py's read_user sees no key here.
    for (const text of ['auto_migrate : on\n', 'auto_migrate\t: on\n', 'auto_migrate:on\n']) {
      expect(userKeyOn(text, 'auto_migrate'), JSON.stringify(text)).toBe(false)
    }
    // The last line of a key wins — the line the app or `plugin_update.py --set` appended after a hand-written one.
    expect(userKeyOn('auto_migrate: on\nname: x\nauto_migrate: off\n', 'auto_migrate')).toBe(false)
    expect(userKeyOn('auto_migrate: off\r\nauto_migrate: on\r\n', 'auto_migrate')).toBe(true)
    expect(userKeyOn('auto_migrate : on\nauto_migrate: off\n', 'auto_migrate')).toBe(false)
    // A comment needs a space before its #; quotes come off after it.
    expect(userKeyOn('auto_migrate: on#later\n', 'auto_migrate')).toBe(false)
    expect(userKeyOn("auto_migrate: 'on' # start it\n", 'auto_migrate')).toBe(true)
  })

  test('a project is behind when its plugin_version is older than the running one, or names none', async () => {
    const config = (version: string | null) => ({ [`${PROJECT}/.neuroflow/project_config.md`]: `---\r\nnf_schema: 1\r\n${version === null ? '' : `plugin_version: ${version}\r\n`}---\r\n` })
    expect(await projectBehind(memIo(config('0.2.35')), PROJECT, '0.2.36')).toBe(true)
    expect(await projectBehind(memIo(config('0.2.9')), PROJECT, '0.2.10')).toBe(true)
    expect(await projectBehind(memIo(config(null)), PROJECT, '0.2.36')).toBe(true)
    expect(await projectBehind(memIo(config('0.2.36')), PROJECT, '0.2.36')).toBe(false)
    expect(await projectBehind(memIo(config('0.2.35')), PROJECT, null)).toBe(false)
    expect(await projectBehind(memIo({}), PROJECT, '0.2.36')).toBe(false)
  })

  test('the question says what happens, the safe answer first', () => {
    expect(updateQuestion('0.2.36', '0.2.37')).toBe(
      'Update neuroflow 0.2.36 → 0.2.37 now? Claude Code installs it (claude plugin update), the plugins reload, then /neuroflow:migrate runs — it shows its plan before it writes anything.',
    )
  })
})

describe('the notice on the band', () => {
  test('↑ neuroflow 0.2.37 is out — you run 0.2.36, with u: update; the quiet band shows it, a warning', () => {
    const quiet = bandItems(snapshot(), true, null, null, NOTICE)
    expect(quiet.map(item => [item.level, item.glyph, item.text])).toEqual([['warn', '↑', NOTICE_LINE]])
    expect(must(quiet[0], 'the notice').actions?.map(action => [action.key, action.hotkey, action.label, action.act])).toEqual([['nf-update', 'u', 'update', 'update']])
    expect([BAND.update, VIEW_KEYS.band.u]).toEqual(['u', 'update'])
    expect(bandItems(snapshot(), true)).toEqual([])
  })

  test('it stands right before the version notice, and both keys are offered', () => {
    const items = bandItems(snapshot({ pluginVersion: '0.2.35' }), false, null, null, NOTICE)
    expect(items.map(item => item.text)).toEqual([
      NOTICE_LINE,
      'neuroflow 0.2.36 is installed; this project is on 0.2.35 — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date',
    ])
    expect(bandActions(items.slice(0, 2)).map(action => `${action.key} ${action.hotkey}`)).toEqual(['nf-update u', 'nf-migrate m'])
  })

  test('its key comes with it behind another first item, like migrate\'s', () => {
    const items = bandItems(snapshot({ deadlines: [{ date: '2026-12-04', what: 'Abstract', gates: null, daysLeft: 1 }] }), true, null, null, NOTICE)
    expect(items.map(item => item.level)).toEqual(['alert', 'warn'])
    expect(bandActions(items.slice(0, 2)).map(action => `${action.key} ${action.hotkey}`)).toEqual(['nf-update u'])
    expect(bandActions(items.slice(0, 1))).toEqual([])
  })

  test('while it installs: ↻ with no key; installed: u reloads', () => {
    expect(updateBandItem({ ...NOTICE, step: 'updating' })).toEqual({ level: 'warn', glyph: '↻', text: 'updating neuroflow to 0.2.37…' })
    const installed = updateBandItem({ ...NOTICE, step: 'installed' })
    expect([installed.glyph, installed.text]).toEqual(['↑', 'neuroflow 0.2.37 is installed'])
    expect(installed.actions?.map(action => `${action.hotkey}: ${action.label}`)).toEqual(['u: reload'])
  })

  test('the dashboard\'s now tab lists it, Enter on update is the band\'s own act', () => {
    const rows = nowRows(snapshot(), null, { draft: null, drive: null, capture: null, update: NOTICE })
    expect(rows.map(row => `${row.glyph} ${row.text}`)).toEqual([`↑ ${NOTICE_LINE}`])
    expect(must(rows[0], 'the row').actions).toEqual([{ key: 'nf-now-update', label: 'update', act: { kind: 'update' } }])
    expect(nowRows(snapshot(), null, { draft: null, drive: null, capture: null })).toEqual([])
  })
})

// ── in a session ──────────────────────────────────────────────────────────────────────────────

type Answer = { exitCode: number; stdout: string; stderr?: string }
type Options = {
  /** What plugin_update.py --json prints (undefined: no answer at all). */
  check?: unknown
  /** What plugin_update.py --apply --json prints. */
  apply?: Answer
  /** The install never ends: the engine stops it at its time limit (the call rejects once the clock passes it). */
  applyHangs?: boolean
  /** The running version (the plugin's plugin.json). */
  running?: string
  /** The project's plugin_version. */
  project?: string
  userYaml?: string
  stored?: Record<string, unknown>
  /** Commands the engine refuses to run from code. */
  refuse?: readonly string[]
  /** The answer to the question before the update. */
  answer?: string
}
/** What the test saw; `options` and `fs.files` may be changed between sessions (hooks are registered once per test). */
type Seen = { options: Options; fs: FakeFs; dialog: Dialog; gate: Promise<void> | null; checks: string[][]; applies: string[][]; commands: string[]; filled: string[]; toasts: string[]; store: Map<string, unknown>; clock: ReturnType<typeof mock.clock> }

const isUpdate = (argv: readonly string[]): boolean => argv.some(part => /plugin_update\.py$/.test(part))

const CONFIG = `${PROJECT}/.neuroflow/project_config.md`
const USER_YAML = `${HOME}/.neuroflow/user.yaml`
const config = (version: string): string => `---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data\nplugin_version: ${version}\n---\n`

/** Hooks beneath the plugin, registered once per test (before its first call on `$`). */
const setUp = (on: On, options: Options = {}): Seen => {
  const files: Record<string, string> = {
    [CONFIG]: config(options.project ?? '0.2.36'),
    // Not named "neuroflow": the pattern also matches the project, which would then read as the plugin's own repo.
    '*/.claude-plugin/plugin.json': JSON.stringify({ name: 'neuroflow-fixture', version: options.running ?? '0.2.36' }),
  }
  if (options.userYaml !== undefined) files[USER_YAML] = options.userYaml
  const fs = fakeFs(on, files, PROJECT)
  mock.env(on, { HOME })
  const store = new Map(Object.entries(options.stored ?? {}))
  // The question before the update is answered with `answer` when it offers it, else as a stray Enter would.
  const dialog = answerAsks(on, asked => (seen.options.answer !== undefined && asked.options.includes(seen.options.answer) ? seen.options.answer : (asked.options[0] ?? '')))
  const seen: Seen = { options, fs, dialog, gate: null, checks: [], applies: [], commands: [], filled: [], toasts: [], store, clock: mock.clock(on, { now: NOW }) }
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', ($, e) => {
    seen.toasts.push(String((e as unknown as { text: string }).text))
    return { value: undefined }
  })
  // Beneath the mod: what the engine draws when the band has nothing to say.
  on('ui.render', () => ({ type: 'Text', children: ['(the engine draws its own band)'] }) as never)
  on('prompt.fill', ($, e) => {
    seen.filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('command.run', ($, e) => {
    if ((seen.options.refuse ?? []).includes(e.command)) throw new Error(`refused: ${e.command}`)
    seen.commands.push(`${e.command} ${e.args}`.trim())
    return { text: '', ref: 1 }
  })
  on('process.run', async ($, e) => {
    const argv = [...(e as unknown as { argv: string[] }).argv]
    const none = { exitCode: 2, stdout: '', stderr: 'no such script', isStdoutTruncated: false, isStderrTruncated: false }
    if (!isUpdate(argv)) return { value: none }
    if (argv.includes('--apply')) {
      seen.applies.push(argv)
      if (seen.options.applyHangs === true) {
        await seen.clock.sleep(APPLY_TIMEOUT_MS)
        throw new Error('the command was still running at its time limit')
      }
      // An install that takes its time: it answers once the test opens the gate.
      if (seen.gate !== null) await seen.gate
      const apply = seen.options.apply ?? { exitCode: 2, stdout: '' }
      return { value: { exitCode: apply.exitCode, stdout: apply.stdout, stderr: apply.stderr ?? '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    seen.checks.push(argv)
    const check = seen.options.check
    if (check === undefined) return { value: none }
    const newer = (check as { state?: unknown }).state === 'newer'
    return { value: { exitCode: newer ? 1 : 0, stdout: JSON.stringify(check), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return seen
}

const BAND_PROPS = { plugin: 'neuroflow', surface: 'terminal', component: 'AbovePrompt', props: { hasSurvey: false, isWorking: false, maxRows: 4, bodyColumns: 120, scroll: { offset: 0, bodyRows: 4 }, view: {} } }

const drawnBand = async ($: Engine): Promise<{ rows: string[]; keys: string[]; tree: unknown }> => {
  const ui = await $.ui.mount(BAND_PROPS as never)
  const tree = await ui.drawn()
  await ui.unmount()
  return { rows: lines(tree), keys: buttons(tree).map(button => (button.hotkey === undefined ? button.label : `${button.hotkey}: ${button.label}`)), tree }
}

/** Starts a session; the check runs after it started, not awaited by it. */
const start = async ($: Engine, seen: Seen, cwd = PROJECT, isInteractive = true): Promise<void> => {
  await $.session.start({ cwd, surface: 'terminal', isInteractive })
  await seen.clock.settle()
  await pause(20)
}

/** Presses the band's u and lets the queued install run. */
const pressUpdate = async ($: Engine, seen: Seen): Promise<void> => {
  const ui = await $.ui.mount(BAND_PROPS as never)
  await ui.press({ key: 'nf-update' })
  await ui.unmount()
  await seen.clock.settle()
  await pause(20)
}

describe('the notice in a session', () => {
  test('newer: the band reads ↑ neuroflow 0.2.37 is out — you run 0.2.36, with u', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER })
    await start($, seen)
    expect(seen.checks.length).toBe(1)
    expect(must(seen.checks[0], 'the check').slice(-1)).toEqual(['--json'])
    const band = await drawnBand($)
    expect(band.rows.slice(0, 2)).toEqual(['◌', `↑ ${NOTICE_LINE}`])
    expect(band.keys).toEqual(['u: update', 'd: dashboard', 'x: hide today'])
    expect(keyProblems(band.tree, 'band')).toEqual([])
    // Nothing runs on its own: no install, no command.
    expect([seen.applies, seen.commands]).toEqual([[], []])
  })

  test('current, off, unknown, development, garbage or no answer: no line', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER })
    await start($, seen)
    expect((await drawnBand($)).rows).toContain(`↑ ${NOTICE_LINE}`)
    for (const check of [CURRENT, { state: 'off', running: '0.2.36', published: null }, { state: 'unknown', running: '0.2.36', published: null }, { state: 'development', running: '0.2.36' }, 'not json', undefined]) {
      seen.options.check = check
      await start($, seen)
      expect(JSON.stringify((await drawnBand($)).tree), JSON.stringify(check ?? 'no answer')).not.toContain('is out')
    }
    expect(seen.checks.length).toBe(7)
  })

  test('a headless session and a folder without a project never ask', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER })
    await start($, seen, PROJECT, false)
    await start($, seen, '/elsewhere')
    expect(seen.checks).toEqual([])
  })

  test('the band off: plugin_update.py is not run', { options: { runtime: 'observe', band: 'off' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER })
    await start($, seen)
    expect(seen.checks).toEqual([])
  })
})

describe('u: update, reload, migrate', () => {
  test('u asks first; a stray Enter (Not now) changes nothing', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER })
    await start($, seen)
    await pressUpdate($, seen)
    expect(seen.dialog.asked).toEqual([{ question: updateQuestion('0.2.36', '0.2.37'), options: ['Not now', 'Update'], header: 'neuroflow' }])
    expect(seen.applies).toEqual([])
    expect(seen.store.get(UPDATE_PENDING)).toBeUndefined()
    expect((await drawnBand($)).rows).toContain(`↑ ${NOTICE_LINE}`)
  })

  test('Update, and it does not run: the toast says why, the notice comes back, nothing is pending', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', apply: { exitCode: 2, stdout: JSON.stringify({ outcome: 'failed', running: '0.2.36', installed: null, reload_needed: false, plugin: 'neuroflow@neuroflow', why: NOT_ON_PATH }) } })
    await start($, seen)
    await pressUpdate($, seen)
    expect(seen.applies.length).toBe(1)
    expect(must(seen.applies[0], 'the install').slice(-2)).toEqual(['--apply', '--json'])
    expect(seen.toasts).toContain(`neuroflow: the update did not run — ${NOT_ON_PATH}`)
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
    expect((await drawnBand($)).rows).toContain(`↑ ${NOTICE_LINE}`)
    expect(seen.commands).toEqual([])
  })

  test('Update, installed: the pending update waits for the reload and the plugins reload', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', apply: { exitCode: 0, stdout: JSON.stringify({ outcome: 'updated', running: '0.2.36', installed: '0.2.37', reload_needed: true, plugin: 'neuroflow@neuroflow', why: null }) } })
    await start($, seen)
    let open = (): void => undefined
    seen.gate = new Promise<void>(resolve => {
      open = resolve
    })
    // The yes stores the pending update before anything redraws; the install runs from the clock, and the band says so.
    const ui = await $.ui.mount(BAND_PROPS as never)
    await ui.press({ key: 'nf-update' })
    await ui.unmount()
    // With the project where the person said yes: /neuroflow:migrate starts there after the reload.
    expect(seen.store.get(UPDATE_PENDING)).toEqual({ step: 'apply', from: '0.2.36', to: '0.2.37', at: NOW, root: ROOT })
    await seen.clock.settle()
    await pause(20)
    expect(seen.applies.length).toBe(1)
    const updating = await drawnBand($)
    expect(updating.rows).toContain('↻ updating neuroflow to 0.2.37…')
    expect(updating.keys).toEqual(['d: dashboard', 'x: hide today'])
    open()
    await pause(20)
    expect(seen.commands).toEqual(['reload-plugins'])
    expect(seen.store.get(UPDATE_PENDING)).toEqual({ step: 'reload', from: '0.2.36', to: '0.2.37', at: NOW, root: ROOT })
    const band = await drawnBand($)
    expect(band.rows).toContain('↑ neuroflow 0.2.37 is installed')
    expect(band.keys[0]).toBe('u: reload')
    // Not migrated with the old version's rules.
    expect(seen.commands).not.toContain('neuroflow:migrate')
  })

  test('the reload refused from code: a toast says how, nothing goes into the prompt; u (a press) puts /reload-plugins there', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', refuse: ['reload-plugins'], apply: { exitCode: 0, stdout: JSON.stringify({ outcome: 'updated', running: '0.2.36', installed: '0.2.37', reload_needed: true, plugin: 'neuroflow@neuroflow', why: null }) } })
    await start($, seen)
    await pressUpdate($, seen)
    // The install ended minutes after the press: the person may be typing, so the box is left alone.
    expect(seen.filled).toEqual([])
    expect(seen.toasts).toContain('neuroflow 0.2.37 is installed — u on the band puts /reload-plugins in the prompt (or type it, or restart Claude Code); /neuroflow:migrate then starts')
    await pressUpdate($, seen)
    expect(seen.filled).toEqual(['/reload-plugins'])
    expect(seen.toasts).toContain('neuroflow: /reload-plugins is in the prompt — Esc, then Enter loads neuroflow 0.2.37; /neuroflow:migrate then starts')
    expect(seen.applies.length).toBe(1)
  })

  test('the install stopped at its time limit: it ran once, no other Python runs it again, and the toast says it did not finish', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', applyHangs: true })
    await start($, seen)
    await pressUpdate($, seen)
    expect(seen.applies.length).toBe(1)
    await seen.clock.advance(APPLY_TIMEOUT_MS)
    await pause(20)
    expect(seen.applies.length).toBe(1)
    expect(must(seen.applies[0], 'the install')[0]).toBe('python')
    expect(seen.toasts).toContain('neuroflow: the update did not run — plugin_update.py did not finish within 330 s')
    expect(seen.toasts.join('\n')).not.toContain('no Python interpreter found')
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
    expect((await drawnBand($)).rows).toContain(`↑ ${NOTICE_LINE}`)
  })

  test('the marketplace does not offer it yet: nothing installed, no migrate, and the notice for that version stays away', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', apply: { exitCode: 0, stdout: JSON.stringify({ outcome: 'up_to_date', running: '0.2.36', installed: '0.2.36', reload_needed: false, plugin: 'neuroflow@lab', why: null }) } })
    await start($, seen)
    await pressUpdate($, seen)
    expect(seen.commands).toEqual([])
    expect(seen.toasts).toContain('neuroflow 0.2.37 is published, but the marketplace Claude Code installs neuroflow from does not offer it yet — nothing was installed')
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
    expect(seen.store.get(UPDATE_UNAVAILABLE)).toBe('0.2.37')
    expect(JSON.stringify((await drawnBand($)).tree)).not.toContain('is out')
    // The next session: the check still says 0.2.37, and the band does not offer it again.
    await start($, seen)
    expect(seen.checks.length).toBe(2)
    expect(JSON.stringify((await drawnBand($)).tree)).not.toContain('is out')
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual([])
    // A still newer version is offered.
    seen.options.check = { ...NEWER, published: '0.2.38' }
    await start($, seen)
    expect((await drawnBand($)).rows).toContain('↑ neuroflow 0.2.38 is out — you run 0.2.36')
  })

  test('a fresh load of the module while it installs: the line is built again, never a stuck ↻', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', apply: { exitCode: 2, stdout: JSON.stringify({ outcome: 'failed', running: '0.2.36', installed: null, reload_needed: false, plugin: 'neuroflow@neuroflow', why: NOT_ON_PATH }) } })
    await start($, seen)
    let open = (): void => undefined
    seen.gate = new Promise<void>(resolve => {
      open = resolve
    })
    await pressUpdate($, seen)
    expect((await drawnBand($)).rows).toContain('↻ updating neuroflow to 0.2.37…')
    // A reload or a worker respawn: the install of the earlier load can no longer end, so its line goes.
    await start($, seen)
    const band = await drawnBand($)
    expect(band.rows).not.toContain('↻ updating neuroflow to 0.2.37…')
    expect(band.rows).toContain(`↑ ${NOTICE_LINE}`)
    expect(band.keys[0]).toBe('u: update')
    open()
    await pause(20)
  })

  test('nothing newer to load, the offered version already there: /neuroflow:migrate starts now', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', apply: { exitCode: 0, stdout: JSON.stringify({ outcome: 'up_to_date', running: '0.2.37', installed: '0.2.37', reload_needed: false, plugin: 'neuroflow@neuroflow', why: null }) } })
    await start($, seen)
    await pressUpdate($, seen)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
    expect(JSON.stringify((await drawnBand($)).tree)).not.toContain('is out')
  })

  test('that migrate refused from code: a toast says to type it, nothing goes into the prompt', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, answer: 'Update', refuse: ['neuroflow:migrate'], apply: { exitCode: 0, stdout: JSON.stringify({ outcome: 'up_to_date', running: '0.2.37', installed: '0.2.37', reload_needed: false, plugin: 'neuroflow@neuroflow', why: null }) } })
    await start($, seen)
    await pressUpdate($, seen)
    expect(seen.commands).toEqual([])
    expect(seen.filled).toEqual([])
    expect(seen.toasts).toContain('neuroflow: type /neuroflow:migrate to bring the project up to date')
  })
})

describe('after the reload, or a restart', () => {
  const reload = (at = NOW - MIN) => ({ [UPDATE_PENDING]: { step: 'reload', from: '0.2.36', to: '0.2.37', at } })

  test('the new version runs: /neuroflow:migrate starts a moment after the start, once', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: { ...CURRENT, running: '0.2.37', published: '0.2.37' }, running: '0.2.37', stored: reload() })
    await start($, seen)
    // Never inside the start: $.command.run rejects there.
    expect(seen.commands).toEqual([])
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.toasts).toContain('neuroflow 0.2.37 is loaded — /neuroflow:migrate starts; it shows its plan first')
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
  })

  test('the old version still runs: kept, the band offers u for /reload-plugins and asks GitHub nothing', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: NEWER, stored: reload() })
    await start($, seen)
    expect(seen.checks).toEqual([])
    const band = await drawnBand($)
    expect(band.rows).toContain('↑ neuroflow 0.2.37 is installed')
    expect(band.keys[0]).toBe('u: reload')
    await pressUpdate($, seen)
    expect(seen.filled).toEqual(['/reload-plugins'])
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual([])
    expect(asPending(seen.store.get(UPDATE_PENDING))?.step).toBe('reload')
  })

  test('a cut-off install or a day-old pending update is forgotten', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT, running: '0.2.37' })
    const stale = [
      // An install of 0.2.38 cut off before it landed (0.2.37 still runs).
      { step: 'apply', from: '0.2.37', to: '0.2.38', at: NOW - APPLY_STALE_MS - MIN },
      { step: 'reload', from: '0.2.36', to: '0.2.37', at: NOW - PENDING_STALE_MS - MIN },
      { step: 'apply', from: '0.2.36', to: '0.2.37', at: NOW - PENDING_STALE_MS - MIN },
    ]
    for (const pending of stale) {
      seen.store.set(UPDATE_PENDING, pending)
      await start($, seen)
      await seen.clock.advance(AFTER_START_MS)
      await pause(20)
      expect(seen.store.get(UPDATE_PENDING), JSON.stringify(pending)).toBe(null)
      expect(seen.commands).toEqual([])
    }
    // An install under ten minutes old may still be under way: kept.
    const fresh = { step: 'apply', from: '0.2.37', to: '0.2.38', at: NOW - MIN }
    seen.store.set(UPDATE_PENDING, fresh)
    await start($, seen)
    expect(seen.store.get(UPDATE_PENDING)).toEqual(fresh)
  })

  test('an install whose module was dropped before it stored the reload: once its version runs, /neuroflow:migrate starts, once', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const apply = { step: 'apply', from: '0.2.36', to: '0.2.37', at: NOW - APPLY_STALE_MS - MIN, root: ROOT }
    const seen = setUp(on, { check: { ...CURRENT, running: '0.2.37', published: '0.2.37' }, running: '0.2.37', stored: { [UPDATE_PENDING]: apply } })
    await start($, seen)
    expect(seen.commands).toEqual([])
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.toasts).toContain('neuroflow 0.2.37 is loaded — /neuroflow:migrate starts; it shows its plan first')
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
  })

  test('a migrate refused from code: a toast says to type it, nothing goes into the prompt', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT, running: '0.2.37', stored: reload(), refuse: ['neuroflow:migrate'] })
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.filled).toEqual([])
    expect(seen.toasts).toContain('neuroflow: type /neuroflow:migrate to bring the project up to date')
  })

  test('an update said yes to in another project: left for that project, which migrates when it opens', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const installed = JSON.stringify({ outcome: 'updated', running: '0.2.36', installed: '0.2.37', reload_needed: true, plugin: 'neuroflow@neuroflow', why: null })
    const seen = setUp(on, { check: NEWER, answer: 'Update', refuse: ['reload-plugins'], apply: { exitCode: 0, stdout: installed } })
    seen.fs.files[fsKey(`${OTHER}/.neuroflow/project_config.md`)] = config('0.2.36')
    // The yes is given in the other project; the reload has not happened yet.
    await start($, seen, OTHER)
    await pressUpdate($, seen)
    const pending = must(asPending(seen.store.get(UPDATE_PENDING)), 'the pending update')
    expect([pending.step, pending.root === undefined ? undefined : pending.root.replace(/^[a-z]:/, '')]).toEqual(['reload', OTHER])
    // This project, the old version still running: the installed item shows here too, u fills /reload-plugins.
    await start($, seen)
    expect((await drawnBand($)).rows).toContain('↑ neuroflow 0.2.37 is installed')
    // The new version loads here: no migrate in this project, the pending update stays for the other one.
    seen.fs.files[fsKey('*/.claude-plugin/plugin.json')] = JSON.stringify({ name: 'neuroflow-fixture', version: '0.2.37' })
    seen.options.check = { ...CURRENT, running: '0.2.37', published: '0.2.37' }
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual([])
    expect(seen.store.get(UPDATE_PENDING)).toEqual(pending)
    // The project where the person said yes: /neuroflow:migrate starts there.
    await start($, seen, OTHER)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.store.get(UPDATE_PENDING)).toBe(null)
  })

  test('with the update left for another project, auto_migrate still decides here', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const elsewhere = { step: 'reload', from: '0.2.36', to: '0.2.37', at: NOW - MIN, root: fold(OTHER) }
    const seen = setUp(on, { check: { ...CURRENT, running: '0.2.37', published: '0.2.37' }, running: '0.2.37', project: '0.2.36', userYaml: 'auto_migrate: on\n', stored: { [UPDATE_PENDING]: elsewhere } })
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.toasts).toContain('neuroflow: auto_migrate is on — /neuroflow:migrate starts; it shows its plan first')
    expect(seen.store.get(UPDATE_PENDING)).toEqual(elsewhere)
  })
})

describe('auto_migrate', () => {
  test('on, a project on an older neuroflow: /neuroflow:migrate starts a moment after the start, once per session', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT, project: '0.2.35', userYaml: 'name: Ada\r\nauto_migrate: on\r\n' })
    await start($, seen)
    expect(seen.commands).toEqual([])
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.toasts).toContain('neuroflow: auto_migrate is on — /neuroflow:migrate starts; it shows its plan first')
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
  })

  test('off, absent, or the project current: nothing starts', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT })
    const cases: { project: string; userYaml: string | null }[] = [
      { project: '0.2.35', userYaml: 'auto_migrate: off\n' },
      { project: '0.2.35', userYaml: null },
      { project: '0.2.35', userYaml: 'name: Ada\n' },
      { project: '0.2.36', userYaml: 'auto_migrate: on\n' },
    ]
    for (const item of cases) {
      seen.fs.files[fsKey(CONFIG)] = config(item.project)
      if (item.userYaml === null) delete seen.fs.files[fsKey(USER_YAML)]
      else seen.fs.files[fsKey(USER_YAML)] = item.userYaml
      await start($, seen)
      await seen.clock.advance(AFTER_START_MS)
      await pause(20)
      expect(seen.commands, JSON.stringify(item)).toEqual([])
    }
  })

  test('never in a session nobody watches', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT, project: '0.2.35', userYaml: 'auto_migrate: on\n', running: '0.2.37', stored: reload() })
    await start($, seen, PROJECT, false)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual([])
    expect(asPending(seen.store.get(UPDATE_PENDING))?.step).toBe('reload')
  })

  test('a neuroflow command already running at that moment runs Automatic migrate by its own prose: the mod starts none, nor after a reload', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT, project: '0.2.35', userYaml: 'auto_migrate: on\n' })
    await start($, seen)
    // `claude "/neuroflow:data-analyze"`: a full-lifecycle command, before the delayed check.
    await $.command.run({ command: 'neuroflow:data-analyze', args: '', ...typed } as never)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:data-analyze'])
    expect(seen.toasts.join('\n')).not.toContain('auto_migrate is on')
    // The plugins reload later in the session, the project still behind (the plan was declined): still none.
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:data-analyze'])
  })

  test('a /neuroflow:migrate the person ran counts for the session: a later reload with auto_migrate on starts none', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: CURRENT, project: '0.2.35', userYaml: 'auto_migrate: off\n' })
    await start($, seen)
    await $.command.run({ command: 'neuroflow:migrate', args: '--update', ...typed } as never)
    expect(seen.commands).toEqual(['neuroflow:migrate --update'])
    // auto_migrate is turned on, and the plugins reload (as /migrate --update asks) with the project still behind.
    seen.fs.files[fsKey(USER_YAML)] = 'auto_migrate: on\n'
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate --update'])
  })

  test('with an update pending too, /neuroflow:migrate starts once', { options: { runtime: 'observe', band: 'quiet' } }, async ($, on) => {
    const seen = setUp(on, { check: { ...CURRENT, running: '0.2.37', published: '0.2.37' }, running: '0.2.37', project: '0.2.36', userYaml: 'auto_migrate: on\n', stored: reload() })
    await start($, seen)
    await seen.clock.advance(AFTER_START_MS)
    await pause(20)
    expect(seen.commands).toEqual(['neuroflow:migrate'])
    expect(seen.toasts.filter(toast => toast.includes('/neuroflow:migrate starts'))).toEqual(['neuroflow 0.2.37 is loaded — /neuroflow:migrate starts; it shows its plan first'])
  })

  function reload(at = NOW - MIN): Record<string, unknown> {
    return { [UPDATE_PENDING]: { step: 'reload', from: '0.2.36', to: '0.2.37', at } }
  }
})
