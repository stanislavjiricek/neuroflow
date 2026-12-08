// The neuroflow app in the live session (commands/app.md, skills/phase-app).
//  - /neuroflow:app is answered in code: app.py open (or status, stop, open --screen, open --offline) runs with the session's working
//    folder as the context, and one line answers — the URL it opened, or the error with its fix. No model turn.
//    --remote, and any other argument, goes to the prose.
//  - The bridge: the app appends each command the person sends to the live session to ~/.neuroflow/app/requests.jsonl.
//    This file notices the pending ones for this project (or for none) as an interactive session starts, when a turn
//    ends, and every BRIDGE_POLL_MS while no turn runs (a chained $.clock.after, so a request appears without the
//    person typing); the band (views.tsx) offers the newest and appends its taken or dismissed line. Reading only: a
//    look stats the file and reads it only when it changed.
//  - Running on its own (`app_requests: run`, the default): the person's own question or task from the app
//    (`/neuroflow:app --ask {thread}`, `/neuroflow:tasks --agent {slug}`, for this project, under ten minutes old)
//    runs here as its own turn once the session is idle, as if typed: claimed first through `app.py mark
//    --if-pending`, so of two sessions of one project only one runs it. Any other command is offered on the band.
//  - The heartbeat: on every tick of that chain (and as the session starts and a turn ends) the mod writes
//    ~/.neuroflow/app/sessions/{session}.json `{session, cwd, at, version}`, so the app gives a project's task to the
//    live session while it is fresh (under 30 s); at session end app.py session-end removes it. Liveness, not a
//    durable fact: a heartbeat a crash leaves behind is simply stale 30 s later.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { APP_SCRIPT, APP_TIMEOUT_MS, BRIDGE_POLL_MS, SESSION_END_TIMEOUT_MS, appAnswer, appArgs, appMode, autoRequest, heartbeatPath, heartbeatText, isSessionId, markRequest, pendingRequests, requestsPath, sessionEndArgs } from '../lib/app'
import { manifestVersion } from '../lib/config'
import type { NfIo } from '../lib/io'
import type { NfOptions } from '../lib/options'
import { join, toSlash } from '../lib/paths'
import { runScript } from '../lib/scripts'
import { TURN_ENDS } from '../lib/matchers'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
/** Whether the person's own requests from the app run here on their own (the `app_requests` option). */
let autoRun = true
const bridgeAtom = atom({ plugin: 'neuroflow', key: 'appBridge' } as const, null)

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

/**
 * Looks at requests.jsonl and keeps this project's pending requests in the bridge's state. The file is read only when
 * its size or time changed since the last look (`force` reads it anyway). Never throws.
 */
const look = async ($: EngineInterface, force: boolean): Promise<void> => {
  const scope = await read($, scopeAtom)
  const bridge = await read($, bridgeAtom)
  if (bridge === null || !scope?.isActive || scope.isHeadless) return
  const io = ioOf($)
  const home = await io.home()
  const now = await $.clock.now()
  if (home === undefined || home === '') return
  const path = requestsPath(toSlash(home))
  const stat = await $.fs.stat(path).then(found => (found.kind === 'file' ? `${found.size}:${found.mtimeMs}` : null), () => null)
  if (stat === null) {
    await update($, bridgeAtom, current => (current === null ? null : { ...current, pending: [], seen: null, lookedAt: now }))
    return
  }
  if (!force && stat === bridge.seen) {
    await update($, bridgeAtom, current => (current === null ? null : { ...current, lookedAt: now }))
    await runRequest($).catch(() => undefined)
    return
  }
  const pending = pendingRequests(await io.read(path), scope.root, now)
  await update($, bridgeAtom, current => (current === null ? null : { ...current, pending, seen: stat, lookedAt: now }))
  await runRequest($).catch(() => undefined)
}

/**
 * The person's own question or task from the app runs here, as its own turn: only while no turn runs, claimed first
 * (app.py mark --if-pending appends `taken` only while it is still pending), then submitted as if typed — the
 * command reads the thread or the task it names. A claim another session won runs nothing; a claim that could not be
 * written leaves the request to the band.
 */
const runRequest = async ($: EngineInterface): Promise<void> => {
  if (!autoRun) return
  const bridge = await read($, bridgeAtom)
  const scope = await read($, scopeAtom)
  if (bridge === null || bridge.turn !== null || !scope?.root) return
  const request = autoRequest(bridge.pending, bridge.handled, scope.root, await $.clock.now())
  if (request === null) return
  await update($, bridgeAtom, current => (current === null ? null : { ...current, handled: [...current.handled, request.id].slice(-200) }))
  const io = ioOf($)
  const home = await io.home()
  if (home === undefined || home === '') return
  const claimed = await markRequest(io, toSlash(home), request.id, 'taken', true)
  if (claimed === 'failed') {
    await update($, bridgeAtom, current => (current === null ? null : { ...current, handled: current.handled.filter(id => id !== request.id) }))
    return
  }
  if (claimed !== 'written') return
  $.ui.toast(`neuroflow: running ${request.command} from the app`)
  void $.prompt.submit({ text: request.command, asUser: true }).catch(() => undefined)
}

/** Writes this session's heartbeat (the session's id and folder, now). Never throws. */
const beat = async ($: EngineInterface): Promise<void> => {
  const bridge = await read($, bridgeAtom)
  const session = bridge?.session ?? null
  if (bridge === null || session === null) return
  const io = ioOf($)
  const home = await io.home()
  if (home === undefined || home === '') return
  const now = await $.clock.now()
  await io.write(heartbeatPath(toSlash(home), session), heartbeatText(session, await $.session.cwd(), now, bridge.version ?? null))
}

/** Looks every BRIDGE_POLL_MS while no turn runs, for as long as this chain is the session's; beats on every tick. */
const poll = ($: EngineInterface, chain: number): void => {
  $.clock.after(BRIDGE_POLL_MS, () => {
    void (async () => {
      const bridge = await read($, bridgeAtom)
      if (bridge === null || bridge.chain !== chain) return
      await beat($).catch(() => undefined)
      if (bridge.turn === null) await look($, false).catch(() => undefined)
      else {
        const now = await $.clock.now()
        await update($, bridgeAtom, current => (current === null ? null : { ...current, lookedAt: now }))
      }
      poll($, chain)
    })().catch(() => undefined)
  })
}

export const registerApp = (on: On, opts: NfOptions): void => {
  autoRun = opts.appRequests === 'run'
  // /neuroflow:app: app.py answers, the mod says its one line. --remote and anything else: the prose.
  on('command.run', { command: 'neuroflow:app' }, async ($, e, next) => {
    const mode = appMode(e.args)
    if (mode === null) return next(e)
    const cwd = toSlash(await $.session.cwd())
    const timeoutMs = mode === 'status' || mode === 'stop' ? APP_TIMEOUT_MS[mode] : APP_TIMEOUT_MS.open
    const run = await runScript(ioOf($), APP_SCRIPT, appArgs(mode, cwd), { cwd, timeoutMs })
    return { text: appAnswer(mode, run) }
  }).catch(($, e, next) => next(e))

  // The bridge, where the band can offer a request: an interactive session in a project, the band not off.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    const scope = await read($, scopeAtom)
    if (!scope?.isActive || scope.isHeadless || opts.band === 'off') {
      await update($, bridgeAtom, () => null)
      return result
    }
    const chain = await $.clock.now()
    const id = await $.session.id().catch(() => '')
    const session = isSessionId(id) ? id : null
    const version = manifestVersion(await ioOf($).read(join($.plugin.root, '.claude-plugin/plugin.json')))
    await update($, bridgeAtom, () => ({ pending: [], handled: [], seen: null, turn: null, chain, lookedAt: chain, session, version }))
    await beat($).catch(() => undefined)
    await look($, true).catch(() => undefined)
    poll($, chain)
    return result
  }).catch(($, e, next) => next(e))

  // The session ends: its heartbeat goes (app.py session-end). Within the end's short bound; a heartbeat left behind
  // is stale 30 s later anyway.
  on('session.end', async ($, e, next) => {
    const bridge = await read($, bridgeAtom)
    const session = bridge?.session ?? null
    if (bridge !== null && session !== null) {
      const home = await ioOf($).home()
      if (home !== undefined && home !== '') {
        await runScript(ioOf($), APP_SCRIPT, sessionEndArgs(toSlash(home), session), { timeoutMs: SESSION_END_TIMEOUT_MS }).catch(() => undefined)
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // A model turn runs: the 5 s look waits for it to end (turn.start comes only for the main loop's turns).
  on('turn.start', async ($, e, next) => {
    if ((await read($, bridgeAtom)) !== null) await update($, bridgeAtom, current => (current === null ? null : { ...current, turn: e.turnId }))
    return next(e)
  }).catch(($, e, next) => next(e))

  // A turn ended: look now, and start the chain again if a hot reload cancelled it (no look for three periods).
  on('turn.complete', { reason: TURN_ENDS }, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    const bridge = await read($, bridgeAtom)
    if (bridge === null) return result
    await update($, bridgeAtom, current => (current === null ? null : { ...current, turn: null }))
    await beat($).catch(() => undefined)
    await look($, false).catch(() => undefined)
    const now = await $.clock.now()
    if (bridge.lookedAt === null || now - bridge.lookedAt > 3 * BRIDGE_POLL_MS) {
      await update($, bridgeAtom, current => (current === null ? null : { ...current, chain: now }))
      poll($, now)
    }
    return result
  }).catch(($, e, next) => next(e))
}
