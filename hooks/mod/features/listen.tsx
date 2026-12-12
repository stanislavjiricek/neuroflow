// neuroflow live in the terminal (/neuroflow:live) — this session's side of the one listener on the machine.
//  - /neuroflow:live, --focus, --global, --stop and --status are answered in code: live_listen.py starts, switches,
//    stops or reports the listener, and one line answers. --setup, and anything else, goes to the prose.
//  - While a listener runs (~/.neuroflow/app/live/listen.json fresh), every LISTEN_TICK_MS: the terminal's focus (the
//    engine's `focus`), this session's presence for the listener (written on a change and every BEAT_MS), and its
//    inbox — a spoken prompt is submitted as if typed, a stop ends the running turn. With none running, the file is
//    looked for every LISTEN_IDLE_MS, and nothing is written. A session that ends simply stops writing its presence:
//    6 s later the listener no longer sends there.
//  - The answer to a spoken prompt goes back (replies/{id}.json) as its turn completes, for the voice.
//  - The band: where the words go and what live is doing (lib/listen.ts).
// Without the mod, the listener has no session to prompt: the prose says so (commands/live.md).
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfListenState, NfLiveListen } from '../../../types'
import { isSessionId } from '../lib/app'
import type { NfIo } from '../lib/io'
import {
  BEAT_MS, LISTEN_COMMAND, LISTEN_IDLE_MS, LISTEN_SCRIPT, LISTEN_STALE_MS, LISTEN_TICK_MS, LISTEN_TIMEOUT_MS, READ_LISTEN_EVERY,
  endedPath, focusOf, inboxDir, inboxOrder, liveAnswer, liveArgs, liveMode, listenBand, listenPath, parseItem,
  parseListen, presenceKey, presencePath, presenceText, replyPath, replyText, endedWhy,
} from '../lib/listen'
import type { NfOptions } from '../lib/options'
import { join, toSlash } from '../lib/paths'
import { runScript } from '../lib/scripts'
import { TURN_ENDS } from '../lib/matchers'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const INITIAL: NfLiveListen = {
  listener: null, frame: 0, session: null, focus: 'unknown', focusedAt: 0, typedAt: 0, turn: null, asked: null,
  answering: null, handled: [], beat: null, chain: 0,
}
const listenAtom = atom({ plugin: 'neuroflow', key: 'liveListen' } as const, INITIAL)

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

/** The home folder, read once per load of the module. */
let homeCache: string | null = null
const homeOf = async ($: EngineInterface): Promise<string | null> => {
  if (homeCache !== null) return homeCache
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? null
  homeCache = home === null || home === '' ? null : toSlash(home)
  return homeCache
}

/**
 * The inbox: each item once, oldest first, its file emptied before it acts (never acted on again; the listener clears
 * the inbox as it starts and stops). Emptied, not removed: Claude Code 2.1.292 has no $.fs.remove.
 */
const takeInbox = async ($: EngineInterface, home: string, view: NfLiveListen, now: number): Promise<void> => {
  if (view.session === null) return
  const dir = inboxDir(home, view.session)
  const names = await $.fs.list(dir).then(entries => entries.map(entry => entry.name), () => [] as string[])
  for (const name of inboxOrder(names)) {
    if (view.handled.includes(name)) continue
    const path = join(dir, name)
    const text = await $.fs.read(path).then(value => (typeof value === 'string' ? value : null), () => null)
    if (text === null || text.trim() === '') continue  // taken already, or not written whole yet
    const item = parseItem(name, text, now)
    await $.fs.write(path, '').catch(() => undefined)
    await update($, listenAtom, current => ({ ...current, handled: [...current.handled, name].slice(-100) }))
    if (item === null) continue
    if (item.kind === 'stop') {
      const turn = (await read($, listenAtom)).turn
      if (turn !== null) await $.turn.abort({ turnId: turn }).catch(() => undefined)
      await update($, listenAtom, current => ({ ...current, asked: null, answering: null }))
      continue
    }
    await update($, listenAtom, current => ({ ...current, asked: item.id }))
    void $.prompt.submit({ text: item.text ?? '', asUser: true }).catch(() => undefined)
  }
}

/** This session's presence, written when it changed or BEAT_MS after the last. Never throws. */
const beat = async ($: EngineInterface, home: string, now: number): Promise<void> => {
  const view = await read($, listenAtom)
  if (view.session === null) return
  const presence = { session: view.session, cwd: await $.session.cwd(), focus: view.focus, focusedAt: view.focusedAt, typedAt: view.typedAt, busy: view.turn !== null }
  const key = presenceKey(presence)
  if (view.beat !== null && view.beat.key === key && now - view.beat.at < BEAT_MS) return
  await $.fs.write(presencePath(home, view.session), presenceText(presence, now))
  await update($, listenAtom, current => ({ ...current, beat: { key, at: now } }))
}

/**
 * The listener's state. A read that fails while the file is there (the listener replacing it that moment, on
 * Windows) keeps the last state until it is stale: the band never blinks. A file that is gone is a stopped listener.
 */
const readListen = async ($: EngineInterface, home: string, before: NfListenState | null, now: number): Promise<NfListenState | null> => {
  const text = await $.fs.read(listenPath(home)).then(value => (typeof value === 'string' ? value : null), () => null)
  if (text !== null) return parseListen(text, now)
  if (before === null || now - before.at > LISTEN_STALE_MS) return null
  return (await $.fs.exists(listenPath(home)).catch(() => false)) ? before : null
}

/** One tick of this session's chain: the listener's file, the focus, the presence, the inbox; then the next tick. */
const tick = ($: EngineInterface, chain: number, count: number): void => {
  void (async () => {
    const view = await read($, listenAtom)
    if (view.chain !== chain) return
    const home = await homeOf($)
    if (home === null) return
    const before = view.listener
    // with none running, one existence check and nothing more: this runs in every session, all day
    if (before === null && !(await $.fs.exists(listenPath(home)).catch(() => false))) {
      $.clock.after(LISTEN_IDLE_MS, () => tick($, chain, 0))
      return
    }
    const now = await $.clock.now()
    const listener = before === null || count % READ_LISTEN_EVERY === 0 ? await readListen($, home, before, now) : before
    if (listener === null) {
      if (before !== null) {
        await update($, listenAtom, current => ({ ...current, listener: null, beat: null }))
        const why = endedWhy(await $.fs.read(endedPath(home)).then(text => (typeof text === 'string' ? text : null), () => null), now)
        if (why !== null) $.ui.toast(`neuroflow live stopped: ${why}`)
      }
      $.clock.after(LISTEN_IDLE_MS, () => tick($, chain, 0))
      return
    }
    // the session's id, asked only once a listener runs (a session that never uses live never asks)
    if (view.session === null) {
      const id = await $.session.id().catch(() => '')
      await update($, listenAtom, current => ({ ...current, session: isSessionId(id) ? id : null }))
    }
    const focus = focusOf((await $.state.get({ plugin: 'engine', key: 'focus' }).catch(() => ({ value: undefined }))).value)
    await update($, listenAtom, current => ({
      ...current, listener, frame: current.frame + 1, focus,
      focusedAt: focus === 'focused' && (current.focus !== 'focused' || current.focusedAt === 0) ? now : current.focusedAt,
    }))
    await beat($, home, now).catch(() => undefined)
    await takeInbox($, home, await read($, listenAtom), now).catch(() => undefined)
    $.clock.after(LISTEN_TICK_MS, () => tick($, chain, count + 1))
  })().catch(() => $.clock.after(LISTEN_IDLE_MS, () => tick($, chain, 0)))
}

/** Starts this session's chain (again: a hot reload or a start from /neuroflow:live looks at once). */
const startChain = async ($: EngineInterface): Promise<void> => {
  const chain = await $.clock.now()
  await update($, listenAtom, current => ({ ...current, chain }))
  tick($, chain, 0)
}

export const registerListen = (on: On, opts: NfOptions): void => {
  // /neuroflow:live: live_listen.py answers, the mod says its one line. --setup and anything else: the prose.
  on('command.run', { command: LISTEN_COMMAND }, async ($, e, next) => {
    const mode = liveMode(e.args)
    if (mode === null) return next(e)
    const cwd = toSlash(await $.session.cwd())
    const timeoutMs = mode === 'focus' || mode === 'global' ? LISTEN_TIMEOUT_MS.start
      : mode === 'voice-on' || mode === 'voice-off' || mode === 'wake-name' || mode === 'wake-context' ? LISTEN_TIMEOUT_MS.mode
        : LISTEN_TIMEOUT_MS[mode]
    const run = await runScript(ioOf($), LISTEN_SCRIPT, liveArgs(mode), { cwd, timeoutMs })
    if (mode === 'start' || mode === 'focus' || mode === 'global') await startChain($).catch(() => undefined)
    return { text: liveAnswer(mode, run) }
  }).catch(($, e, next) => next(e))

  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    const scope = await read($, scopeAtom)
    if (scope?.isHeadless) return result
    await startChain($)
    return result
  }).catch(($, e, next) => next(e))

  // The person typed here: global mode sends the words to the Claude used last.
  on('prompt.submit', { origin: { kind: /^composer$/ } }, async ($, e, next) => {
    const now = await $.clock.now()
    await update($, listenAtom, current => ({ ...current, typedAt: now }))
    return next(e)
  }).catch(($, e, next) => next(e))

  // A main-loop turn starts: a spoken prompt waiting here is now this turn's (every turn id matches: app.ts holds
  // the catch-all hook of this event).
  on('turn.start', { turnId: /^/ }, async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, listenAtom, current => ({
        ...current, turn: e.turnId,
        answering: current.asked !== null ? { id: current.asked, turn: e.turnId } : current.answering,
        asked: null,
      }))
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The turn ends: the answer to a spoken prompt goes back to the listener, to be read aloud.
  on('turn.complete', { reason: TURN_ENDS }, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const view = await read($, listenAtom)
    await update($, listenAtom, current => ({ ...current, turn: null, answering: null }))
    if (view.answering !== null && view.answering.turn === e.turnId && view.session !== null && view.listener !== null) {
      const home = await homeOf($)
      if (home !== null) await $.fs.write(replyPath(home, view.answering.id), replyText(view.answering.id, view.session, result.text, e.reason, await $.clock.now())).catch(() => undefined)
    }
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (opts.band === 'off' || e.props.hasSurvey || e.surface !== 'terminal') return next(e)
    const view = await read($, listenAtom)
    if (view.listener === null) return next(e)
    const band = listenBand(view.listener, view.session, view.frame, e.props.bodyColumns)
    const { Box, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text dimColor={!band.isMine}>{band.mark} </Text>
          <Text dimColor={!band.isMine}>{band.head}</Text>
          <Text dimColor>  {band.rest}</Text>
        </Text>
        {below}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
