// neuroflow live in the terminal — the band while `meeting_audio.py record` records (/neuroflow:notes --record).
//  - the recorder writes ~/.neuroflow/app/audio/live.json every half second; this looks for it every IDLE_POLL_MS,
//    and while it is there redraws the band every FRAME_MS (the pulse) and reads it again every READ_EVERY frames
//  - the band's line: the pulse (◌ ○ ◎ ◉ ● ◉ ◎ ○), REC and the elapsed time in the warning colour, then
//    `neuroflow live · listening`, a level bar and the last words heard (lib/live.ts)
//  - Claude Code's spinner says `neuroflow live · listening` while a turn runs during the recording (this file's own
//    Spinner hook; features/spinner.ts puts no verb in its place)
// Without the mod the recorder prints each line it hears, and the prose shows them (phase-notes → Recording).
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfOptions } from '../lib/options'
import { FRAME_MS, IDLE_POLL_MS, LIVE_FILE, READ_EVERY, liveBand, liveSpinner, parseLive } from '../lib/live'
import { join } from '../lib/paths'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const liveAtom = atom({ plugin: 'neuroflow', key: 'liveAudio' } as const, { recording: null, frame: 0 })

const homeOf = async ($: EngineInterface): Promise<string | null> => (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? null

const readLive = async ($: EngineInterface) => {
  const home = await homeOf($)
  if (home === null) return null
  const text = await $.fs.read(join(home, ...LIVE_FILE)).then(t => (typeof t === 'string' ? t : null), () => null)
  return parseLive(text, await $.clock.now())
}

/** One tick: while recording, the next frame (and the file every READ_EVERY frames); otherwise a look for the file. */
const tick = ($: EngineInterface, frame: number): void => {
  void (async () => {
    const current = await read($, liveAtom)
    const recording = current.recording
    if (recording === null || frame % READ_EVERY === 0) {
      const found = await readLive($)
      await update($, liveAtom, () => ({ recording: found, frame }))
      $.clock.after(found === null ? IDLE_POLL_MS : FRAME_MS, () => tick($, found === null ? 0 : frame + 1))
      return
    }
    await update($, liveAtom, view => ({ ...view, frame }))
    $.clock.after(FRAME_MS, () => tick($, frame + 1))
  })().catch(() => $.clock.after(IDLE_POLL_MS, () => tick($, 0)))
}

export const registerLive = (on: On, opts: NfOptions): void => {
  let started = false
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    if (!started) {
      started = true
      tick($, 0)
    }
    return result
  }).catch(($, e, next) => next(e))

  // the spinner while a terminal recording runs, in every folder, every turn
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.message !== null) return next(e)
    const recording = (await read($, liveAtom)).recording
    return next(recording === null ? e : { ...e, props: { ...e.props, ...liveSpinner(recording) } })
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (opts.band === 'off' || e.props.hasSurvey || e.surface !== 'terminal') return next(e)
    const view = await read($, liveAtom)
    const scope = await read($, scopeAtom)
    if (view.recording === null || scope?.isHeadless) return next(e)
    const band = liveBand(view.recording, await $.clock.now(), view.frame, e.props.bodyColumns)
    const { Box, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text>{band.pulse} </Text>
          <Text color="warning">{band.rec}</Text>
          <Text dimColor>  {band.rest}</Text>
        </Text>
        {below}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
