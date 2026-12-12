// The live meeting — the nf-meeting pane while `/neuroflow:meeting --live <slug>` runs (phase-meeting → --live).
//  - the command's first run opens the pane beside the prompt without taking the keys, so the notes the person types
//    keep going to the capture, and hands the command on to the prose, which runs the meeting; running it again while
//    that meeting's capture runs gives the pane the keys, answered here, so the capture goes on
//  - the pane shows the meeting's title, when --live started and how long it has run, then UPDATES (● reported,
//    ▸ now, ○ not yet), TENSIONS (the one under discussion ▸), NEW TASKS (linked_tasks the meeting wrote) and
//    DECISIONS, all read from the meeting file and its level's tensions.md, and read again whenever one of them
//    changes (their mtimes, every LIVE_POLL_MS)
//  - next and resolved are Enter on their buttons; each only puts a note in the prompt (`next`, `d: {tension} — `)
//    for the person to send, as they would type it; r reads the file again, q closes the pane
//  - with a meeting recorded by voice in the terminal (--live <slug> --record, #303), the pane follows the recording on
//    its own, every VOICE_POLL_MS: REC and the time, the last words, the proposals waiting for a yes (oldest first,
//    each until it is answered), the voices to name and the digest — read from the recorder's heartbeat
//    (~/.neuroflow/app/audio/live.json) and the extractor's view (…/{session}/view.json). yes and no put the answer
//    (`y p-…`, `n p-…`) in the prompt for the person to send: the capture lets it through to the model
// Without the mod, `next` prints the current item (phase-meeting → --live).
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfLiveMeeting, NfMeetingVoice } from '../../../types'
import type { NfIo } from '../lib/io'
import { NAV, isPastTypeThrough, paneRows, unfocusedHint } from '../lib/keys'
import { MARK, fit, isCompact, measuredRows, paneColumns, rememberViewport, rule, widthClass } from '../lib/layout'
import { LIVE_FILE, liveClock, parseLive } from '../lib/live'
import { currentTension, elapsed, findMeetingFile, itemState, meetingDirs, parseLiveMeeting, parseMeetingVoice, proposalWords, readLiveMeeting, resolvedNote, sectionWindow, voiceFolder } from '../lib/meetings'
import { clockTime } from '../lib/memory'
import type { NfOptions } from '../lib/options'
import { dirname, join, toSlash } from '../lib/paths'
import { CAPTURE_FLAG, captureTarget } from './capture'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const liveAtom = atom({ plugin: 'neuroflow', key: 'liveMeeting' } as const, null)
const openedAtAtom = atom({ plugin: 'neuroflow', key: 'openedAt' } as const, {})
const keyAtAtom = atom({ plugin: 'neuroflow', key: 'keyAt' } as const, {})

export const MEETING_PANE = 'nf-meeting'
/** How often the open pane looks at the meeting file's mtime. */
export const LIVE_POLL_MS = 2_000
/** How often it looks while a meeting is recorded by voice: the proposals come as they are made. */
export const VOICE_POLL_MS = 1_000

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

const isPersonThere = async ($: EngineInterface): Promise<boolean> => (await $.session.surfaces()).length > 0

const mtimeOf = async ($: EngineInterface, file: string): Promise<number> => (await $.fs.stat(file).catch(() => null))?.mtimeMs ?? 0

/**
 * The meeting file's mtime plus its level's tensions.md's (0 when that file is missing), so a tension added during the
 * meeting is read too; 0 when the meeting file gives no mtime (then it is read each time).
 */
const stampOf = async ($: EngineInterface, file: string): Promise<number> => {
  const own = await mtimeOf($, file)
  return own === 0 ? 0 : own + (await mtimeOf($, join(dirname(file), 'tensions.md')))
}

/** The recorder heartbeat last seen without a meeting in it (a recording of notes): read once, not each poll. */
let idleStamp = ''

/**
 * The meeting recorded by voice now (or last, while the pane is open): the recorder's heartbeat, and the extractor's
 * view read again only when it changed. Null when nothing was recorded.
 */
const readVoice = async ($: EngineInterface, current: NfMeetingVoice | null, home: string | null): Promise<NfMeetingVoice | null> => {
  const io = ioOf($)
  if (!home) return current
  const liveFile = join(toSlash(home), ...LIVE_FILE)
  if (current === null) {
    // nothing recorded yet: no heartbeat, or the same one as last time (a recording of notes), is no meeting — an
    // idle pane costs one stat a poll
    const mtime = (await $.fs.stat(liveFile).catch(() => null))?.mtimeMs
    if (mtime === undefined) return null
    const stamp = `${liveFile}@${mtime}`
    if (mtime !== 0 && stamp === idleStamp) return null
    idleStamp = stamp
  }
  const recorder = parseLive(await io.read(liveFile), await io.now())
  const session = recorder !== null && recorder.kind === 'meeting' ? recorder.session : (current?.session ?? null)
  if (session === null) return null
  const viewFile = join(toSlash(home), ...voiceFolder(session), 'view.json')
  const mtime = await mtimeOf($, viewFile)
  if (current !== null && current.session === session && mtime === current.mtime && mtime !== 0) {
    const on = recorder !== null && recorder.session === session
    return { ...current, recording: on, elapsed: on ? recorder.elapsed : current.elapsed, last: on ? recorder.last : current.last }
  }
  return parseMeetingVoice(await io.read(viewFile), session, recorder, mtime) ?? current
}

/** Reads the meeting file into the pane's state (a missing file leaves what was read last). */
const reread = async ($: EngineInterface): Promise<void> => {
  const live = await read($, liveAtom)
  if (live === null) return
  const view = await readLiveMeeting(ioOf($), live.file, live.slug)
  const mtime = await stampOf($, live.file)
  const minute = Math.floor((await $.clock.now()) / 60_000)
  await update($, liveAtom, current => (current === null || current.file !== live.file ? current : { ...current, mtime, minute, view: view ?? current.view }))
}

/** Whether the voice part still changes: recording, or its extractor not ended yet (the final pass runs). */
const voiceRuns = (voice: NfMeetingVoice | null | undefined): boolean => voice != null && (voice.recording || !voice.ended)

/**
 * While the pane is open on this meeting: the file read again when it changed, the elapsed time redrawn each minute,
 * and a meeting recorded by voice followed every VOICE_POLL_MS.
 */
const poll = ($: EngineInterface, file: string, home: string | null, every: number = LIVE_POLL_MS, idle = 0): void => {
  $.clock.after(every, () => {
    void (async () => {
      const live = await read($, liveAtom)
      if (live === null || live.file !== file) return
      const mtime = await stampOf($, file)
      const minute = Math.floor((await $.clock.now()) / 60_000)
      // A file system that gives no mtime (0) is read each time.
      const changed = mtime === 0 || mtime !== live.mtime
      if (changed) await reread($)
      else if (minute !== live.minute) await update($, liveAtom, current => (current === null ? null : { ...current, minute }))
      // no recording seen yet: looked for when the meeting file changed (the consent line comes first) and every
      // third poll; once one runs, every VOICE_POLL_MS
      if (live.voice == null && !changed && idle % 3 !== 0) {
        poll($, file, home, LIVE_POLL_MS, idle + 1)
        return
      }
      const voice = await readVoice($, live.voice ?? null, home)
      if (JSON.stringify(voice) !== JSON.stringify(live.voice ?? null)) {
        await update($, liveAtom, current => (current === null || current.file !== file ? current : { ...current, voice }))
      }
      poll($, file, home, voiceRuns(voice) ? VOICE_POLL_MS : LIVE_POLL_MS, voice == null ? idle + 1 : 0)
    })().catch(() => poll($, file, home))
  })
}

/** Keys typed within TYPE_THROUGH_MS of the pane taking the keys are dropped as typed through (lib/keys.ts). */
const markOpened = async ($: EngineInterface): Promise<void> => {
  const now = await $.clock.now()
  await update($, openedAtAtom, opened => ({ ...opened, [MEETING_PANE]: now }))
}

const noteKey = async ($: EngineInterface): Promise<void> => {
  const now = await $.clock.now()
  await update($, keyAtAtom, keys => ({ ...keys, [MEETING_PANE]: now }))
}

/** r and q: dropped while typed through the pane taking the keys. */
const act =
  ($: EngineInterface, run: () => unknown) =>
  async (): Promise<void> => {
    const now = await $.clock.now()
    const opened = (await read($, openedAtAtom))[MEETING_PANE]
    await noteKey($)
    if (!isPastTypeThrough(now, opened)) return
    await run()
  }

/** next and resolved, Enter on their buttons: also dropped right after another key of the pane. */
const actOn =
  ($: EngineInterface, run: () => unknown) =>
  async (): Promise<void> => {
    const now = await $.clock.now()
    const opened = (await read($, openedAtAtom))[MEETING_PANE]
    const last = (await read($, keyAtAtom))[MEETING_PANE]
    await noteKey($)
    if (!isPastTypeThrough(now, opened, last)) return
    await run()
  }

/** Puts a note in the prompt for the person to send: the capture writes it, as if typed. */
const fillNote = async ($: EngineInterface, text: string, goesTo = 'writes it to the notes'): Promise<void> => {
  const filled = await $.prompt.fill({ text }).then(
    result => result.isFilled,
    () => false,
  )
  $.ui.toast(filled ? `neuroflow: "${text.trim()}" is in the prompt — Esc, then Enter ${goesTo}` : `neuroflow: type ${text.trim()} — Enter ${goesTo}`)
}

const closePane = async ($: EngineInterface): Promise<void> => {
  await update($, liveAtom, () => null)
  await $.ui.close({ id: MEETING_PANE })
}

export const registerMeeting = (on: On, _opts: NfOptions): void => {
  // /neuroflow:meeting --live <slug>: the pane beside the prompt; the prose runs the meeting.
  on('command.run', { command: 'neuroflow:meeting' }, async ($, e, next) => {
    const live = /(?:^|\s)--live\s+(\S+)/.exec(e.args)
    const scope = await read($, scopeAtom)
    if (live === null || !scope?.isActive || scope.root === null || !(await isPersonThere($))) return next(e)
    const io = ioOf($)
    const home = await io.home()
    const found = await findMeetingFile(io, await meetingDirs(io, join(scope.root, '.neuroflow'), home ? toSlash(home) : null), live[1] ?? '')
    if (found === null) return next(e)
    const current = await read($, liveAtom)
    const capture = captureTarget(await io.read(join(scope.root, CAPTURE_FLAG)))
    // The same meeting again while its capture runs: the pane takes the keys; nothing reaches the model.
    if (current !== null && current.file === found.file && capture !== null && toSlash(capture.path).endsWith(`${found.slug}.md`)) {
      await markOpened($)
      await $.ui.open({ id: MEETING_PANE, title: 'meeting', focus: true, rows: paneRows('meeting', measuredRows()), columns: paneColumns('meeting') })
      return { text: 'Meeting pane has the keys — Tab to next or resolved and Enter puts the note in the prompt; r reads again, q closes, Esc back to the prompt (the notes go on).' }
    }
    const view = (await readLiveMeeting(io, found.file, found.slug)) ?? parseLiveMeeting('', found.slug)
    const now = await $.clock.now()
    const meeting: NfLiveMeeting = {
      slug: found.slug,
      level: found.level,
      file: found.file,
      startedAt: now,
      mtime: await stampOf($, found.file),
      minute: Math.floor(now / 60_000),
      view,
      voice: current !== null && current.file === found.file ? (current.voice ?? null) : null,
    }
    await update($, liveAtom, () => meeting)
    // Beside the prompt, not holding the keys: the person's notes keep going to the capture.
    await $.ui.open({ id: MEETING_PANE, title: 'meeting', rows: paneRows('meeting', measuredRows()), columns: paneColumns('meeting') }).catch(() => undefined)
    // the home folder once, for the whole meeting: an idle poll then costs one stat
    poll($, found.file, (await io.home()) ?? null)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: MEETING_PANE }, async ($, e) => {
    rememberViewport(e.viewport)
    const { Box, Button, Text } = $.ui.resolve(e)
    const live = await read($, liveAtom)
    if (live === null) return <Text dimColor>{'No meeting is running — /neuroflow:meeting --live <slug> starts one.'}</Text>
    const { view } = live
    const width = e.props.bodyColumns
    const size = widthClass(width)
    const term = e.surface === 'terminal'
    const compact = isCompact(e.viewport?.rows ?? measuredRows())
    const max = compact ? 3 : 6
    const keysHere = e.surface !== 'terminal' || e.props.isFocused
    const now = await $.clock.now()
    const tension = currentTension(view)
    const position = Math.min(view.position, view.updates.length + view.tensions.length)
    // On a wide pane the new tasks and the decisions stand beside the agenda.
    const side = size === 'wide'
    const columnWidth = side ? Math.floor((width - 3) / 2) : width
    const label = (text: string, count: number): JSX.Element => <Text dimColor>{`${text} ${count}`}</Text>
    const agendaRows = (items: readonly string[], first: number, newOnes: readonly boolean[] = []): JSX.Element[] => {
      const window = sectionWindow(items, first, position, max)
      const rows = window.shown.map(({ item, index }) => {
        const state = itemState(index, position)
        const line = fit(`${state.glyph} ${item}${newOnes[index - first] === true ? ' (new)' : ''}`, columnWidth)
        return state.word === 'now' ? (
          <Text color="suggestion" wrap="truncate-end">{line}</Text>
        ) : (
          <Text dimColor={state.word === 'reported'} wrap="truncate-end">{line}</Text>
        )
      })
      if (window.before > 0) rows.unshift(<Text dimColor>{`  ${window.before} before`}</Text>)
      if (window.after > 0) rows.push(<Text dimColor>{`  +${window.after} more`}</Text>)
      return rows.length > 0 ? rows : [<Text dimColor>  none</Text>]
    }
    const plainRows = (items: readonly string[], empty: string): JSX.Element[] => {
      const shown = items.slice(-max)
      const rows = shown.map(item => <Text wrap="truncate-end">{fit(`· ${item}`, columnWidth)}</Text>)
      if (items.length > shown.length) rows.unshift(<Text dimColor>{`  ${items.length - shown.length} earlier`}</Text>)
      return rows.length > 0 ? rows : [<Text dimColor>{`  ${empty}`}</Text>]
    }
    const gap = compact ? 0 : 1
    const agenda = (
      <Box flexDirection="column" width={columnWidth}>
        {label('UPDATES', view.updates.length)}
        {agendaRows(view.updates, 0)}
        <Box marginTop={gap}>{label('TENSIONS', view.tensions.length)}</Box>
        {agendaRows(
          view.tensions.map(item => item.text),
          view.updates.length,
          view.tensions.map(item => item.isNew),
        )}
      </Box>
    )
    const outcomes = (
      <Box flexDirection="column" width={columnWidth} marginTop={side ? 0 : gap}>
        {label('NEW TASKS', view.newTasks.length)}
        {plainRows(view.newTasks, 'none yet — an a: line becomes one')}
        <Box marginTop={gap}>{label('DECISIONS', view.decisions.length)}</Box>
        {plainRows(view.decisions, 'none yet — a d: line records one')}
      </Box>
    )
    const runOn = (fn: () => unknown) => actOn($, fn)
    const run = (fn: () => unknown) => act($, fn)
    const through = position >= view.updates.length + view.tensions.length
    const voice = live.voice ?? null
    const first = voice?.pending[0] ?? null
    const voiceRows = (): JSX.Element[] => {
      if (voice === null) return []
      const head = voice.recording
        ? `● REC ${liveClock(voice.elapsed)}${voice.last ? ` · “${voice.last}”` : ' · listening'}`
        : voice.ended
          ? `○ recording ended · ${voice.pending.length} waiting`
          : '◉ recording stopped · reading the whole meeting once more…'
      const rows: JSX.Element[] = [
        <Text color={voice.recording ? 'warning' : undefined} dimColor={!voice.recording && voice.ended} wrap="truncate-end">
          {fit(head, width)}
        </Text>,
      ]
      // the agenda follows the talk: where the conversation is now, as the extractor reads it
      if (voice.stopText && voice.recording) rows.push(<Text wrap="truncate-end">{fit(`◉ talk now on: ${voice.stopText}`, width)}</Text>)
      if ((voice.heard ?? []).length > 0) rows.push(<Text wrap="truncate-end">{fit(`HEARD ${(voice.heard ?? []).join(' · ')}`, width)}</Text>)
      const room = compact ? 2 : 5
      rows.push(<Box marginTop={gap}>{label('WAITING FOR YOUR YES', voice.pending.length)}</Box>)
      voice.pending.slice(0, room).forEach((p, index) =>
        rows.push(
          index === 0 ? (
            <Text color="suggestion" wrap="truncate-end">{fit(`▸ ${proposalWords(p)}`, width)}</Text>
          ) : (
            <Text wrap="truncate-end">{fit(`  ${proposalWords(p)}`, width)}</Text>
          ),
        ),
      )
      if (voice.pending.length > room) rows.push(<Text dimColor>{`  +${voice.pending.length - room} more`}</Text>)
      if (voice.pending.length === 0) rows.push(<Text dimColor>{voice.recording ? '  none yet — they come as the talk goes' : '  none'}</Text>)
      for (const ask of voice.ask.slice(0, 1)) {
        rows.push(<Text wrap="truncate-end">{fit(`? who is ${ask.label} — “${ask.sample}” · type ${ask.label} = name`, width)}</Text>)
      }
      if (!compact && voice.digest.length > 0) {
        rows.push(<Box marginTop={gap}>{label('DIGEST', voice.digest.length)}</Box>)
        for (const line of voice.digest.slice(-3)) rows.push(<Text dimColor wrap="truncate-end">{fit(`· ${line}`, width)}</Text>)
      }
      if (term) rows.push(<Text dimColor wrap="truncate-end">{rule(width)}</Text>)
      return rows
    }
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" columnGap={2}>
          <Box flexShrink={0}>
            <Text>{`${MARK} meeting`}</Text>
          </Box>
          <Box flexShrink={1}>
            <Text wrap="truncate-end">{`${view.title} · ${clockTime(live.startedAt)} · ${elapsed(live.startedAt, now)}`}</Text>
          </Box>
        </Box>
        {term ? (
          <Text dimColor wrap="truncate-end">
            {rule(width)}
          </Text>
        ) : null}
        {voiceRows()}
        <Box flexDirection={side ? 'row' : 'column'} columnGap={3}>
          {agenda}
          {outcomes}
        </Box>
        <Box marginTop={gap}>
          <Text dimColor wrap="truncate-end">
            {through ? `agenda through · ${view.notes} notes · done ends the meeting, then --close` : `▸ now · ● reported · ○ not yet · ${view.notes} notes`}
          </Text>
        </Box>
        {term && !compact ? (
          <Text dimColor wrap="truncate-end">
            {rule(width)}
          </Text>
        ) : null}
        {keysHere ? (
          <Box flexDirection={size === 'narrow' ? 'column' : 'row'} justifyContent="space-between" columnGap={2}>
            <Box flexDirection="row" flexWrap="wrap" columnGap={2} flexShrink={1}>
              {first === null ? null : <Button key="nf-meeting-yes" label="yes" plain onPress={runOn(() => fillNote($, `y ${first.id}`, 'sends your yes to Claude'))} />}
              {first === null ? null : <Button key="nf-meeting-no" label="no" plain onPress={runOn(() => fillNote($, `n ${first.id}`, 'sends your no to Claude'))} />}
              {through ? null : <Button key="nf-meeting-next" label="next" plain onPress={runOn(() => fillNote($, 'next'))} />}
              {tension === null ? null : <Button key="nf-meeting-resolved" label="resolved" plain onPress={runOn(() => fillNote($, resolvedNote(tension)))} />}
              <Button key="nf-meeting-reread" label="reread" hotkey={NAV.reread} plain dimColor onPress={run(() => reread($))} />
              <Button key="nf-meeting-close" label="close" hotkey={NAV.close} plain dimColor role="dismiss" onPress={run(() => closePane($))} />
            </Box>
            {term ? (
              <Box flexShrink={0}>
                <Text dimColor>tab, enter: into the prompt · esc: prompt</Text>
              </Box>
            ) : null}
          </Box>
        ) : (
          <Text dimColor wrap="truncate-end">
            {unfocusedHint(`/neuroflow:meeting --live ${live.slug}`)}
          </Text>
        )}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
