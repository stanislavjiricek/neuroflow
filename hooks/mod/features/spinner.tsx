// Spinner verbs — Claude Code's spinner alternates its own words with neuroscience verbs, 1:1 by turn.
//
// A neuroscience turn draws the line in a `Client` (surfaces/spike.tsx) with the neuroflow spike in place of the
// spinner's star; the other turn passes Claude Code's own line through untouched. The verbs, the phase weighting and
// the shuffle bags are lib/verbs.ts. Off with `neuro_verbs: off`; never while a quiet command (/idk) keeps the mod
// silent; never where a state overrides the word (`message`), and only on the terminal: the desktop's spinner row
// says what the step is doing, not a verb.
//
// The plan lives in this registration, not in `$.state`: it is cosmetic and starts over when the module reloads.
import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfOptions } from '../lib/options'
import { join, toSlash } from '../lib/paths'
import { newPlan, nextTurn, reducedMotion, verbPhase } from '../lib/verbs'
import type { SpikeProps, SpinnerPlan } from '../lib/verbs'
import { isQuiet } from './scope'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const snapshotAtom = atom({ plugin: 'neuroflow', key: 'snapshot' } as const, null)
const activeCommandAtom = atom({ plugin: 'neuroflow', key: 'activeCommand' } as const, null)
const quietAtom = atom({ plugin: 'neuroflow', key: 'quietSince' } as const, null)

const TURN_ENDS = /^(answer|aborted|error|refusal)$/

/** A settings file's text, or null when it is missing or unreadable. */
const readText = ($: EngineInterface, path: string): Promise<string | null> =>
  $.fs.read(path).then(text => (typeof text === 'string' ? text : null), () => null)

/** Claude Code's "Reduce motion" setting, from the user, project and local settings files (in that precedence). */
const readReducedMotion = async ($: EngineInterface, cwd: string): Promise<boolean> => {
  const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE'))
  const project = toSlash(cwd)
  return reducedMotion([
    home ? await readText($, join(toSlash(home), '.claude/settings.json')) : null,
    await readText($, join(project, '.claude/settings.json')),
    await readText($, join(project, '.claude/settings.local.json')),
  ])
}

export const registerSpinner = (on: On, opts: NfOptions): void => {
  if (opts.neuroVerbs === 'off') return

  let plan: SpinnerPlan = newPlan()
  let turn = 0
  let still = false
  /** Each spinner instance of a turn keeps the verb (or null: Claude Code's word) and the time it was first drawn. */
  const decided = new Map<string, { verb: string | null; startedAt: number }>()

  // A spinner draws only where a person is; every way a turn ends starts the next one.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    plan = newPlan()
    turn = 0
    decided.clear()
    still = await readReducedMotion($, e.cwd).catch(() => false)
    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', { reason: TURN_ENDS }, async ($, e, next) => {
    const result = await next(e)
    turn += 1
    decided.clear()
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.message !== null) return next(e)
    const command = await read($, activeCommandAtom)
    if (command?.lifecycle === 'quiet' || isQuiet(await read($, quietAtom), await $.clock.now())) return next(e)
    const key = `${turn}:${e.requestId}`
    let choice = decided.get(key)
    if (choice === undefined) {
      const scope = await read($, scopeAtom)
      const project = scope?.isActive ? (await read($, snapshotAtom))?.phase : null
      const drawn = nextTurn(plan, verbPhase([command?.name, command?.phase, project]), Math.random)
      plan = drawn.plan
      choice = { verb: drawn.verb, startedAt: await $.clock.now() }
      decided.set(key, choice)
    }
    if (choice.verb === null) return next(e)
    const { Client } = $.ui.resolve(e)
    const props: SpikeProps = { verb: choice.verb, suffix: e.props.suffix, still, elapsedMs: (await $.clock.now()) - choice.startedAt }
    return <Client key="nf-spike" module="../surfaces/spike.tsx" props={props} />
  }).catch(($, e, next) => next(e))
}
