// Spinner verbs — Claude Code's spinner alternates its own words with neuroscience verbs, 1:1 by turn.
//
// A neuroscience turn rewrites only the spinner's word and suffix (`spiking ~`, lowercase, a wave for the ellipsis):
// Claude Code keeps drawing its star, its animation and its stats (elapsed time, tokens, effort), which reach no hook —
// the Spinner site carries `word`, `message`, `suffix` and `mode` only. The other turn passes the line through untouched. The verbs, the phase weighting and the
// shuffle bags are lib/verbs.ts.
//
// Only where the mod is active (charter rule 23: a neuroflow project, not the home folder, not the plugin's own
// repository). Off with `neuro_verbs: off`; never while a quiet command (/idk) keeps the mod silent; never where a
// state overrides the word (`message`); only on the terminal, since the desktop's spinner row says what the step is
// doing, not a verb.
//
// The plan lives in this registration, not in `$.state`: it is cosmetic and starts over when the module reloads.
import { atom, read } from 'claude-code'
import type { On } from 'claude-code'

import type { NfOptions } from '../lib/options'
import { neuroWord, newPlan, nextTurn, verbPhase } from '../lib/verbs'
import type { SpinnerPlan } from '../lib/verbs'
import { TURN_ENDS } from '../lib/matchers'
import { liveSpinnerWord } from './live'
import { isQuiet } from './scope'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const snapshotAtom = atom({ plugin: 'neuroflow', key: 'snapshot' } as const, null)
const activeCommandAtom = atom({ plugin: 'neuroflow', key: 'activeCommand' } as const, null)
const quietAtom = atom({ plugin: 'neuroflow', key: 'quietSince' } as const, null)


export const registerSpinner = (on: On, opts: NfOptions): void => {
  if (opts.neuroVerbs === 'off') return

  let plan: SpinnerPlan = newPlan()
  let turn = 0
  /** Each spinner instance of a turn keeps its verb (null: Claude Code's word) through the turn's redraws. */
  const decided = new Map<string, string | null>()

  // A spinner draws only where a person is; every way a turn ends starts the next one.
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    plan = newPlan()
    turn = 0
    decided.clear()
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
    // a terminal recording runs (features/live.tsx): the spinner says so, in every folder, every turn
    const live = await liveSpinnerWord($)
    if (live !== null) return next({ ...e, props: { ...e.props, ...live } })
    const scope = await read($, scopeAtom)
    if (!scope?.isActive) return next(e)
    const command = await read($, activeCommandAtom)
    if (command?.lifecycle === 'quiet' || isQuiet(await read($, quietAtom), await $.clock.now())) return next(e)
    const key = `${turn}:${e.requestId}`
    let verb = decided.get(key)
    if (verb === undefined) {
      const project = (await read($, snapshotAtom))?.phase
      const drawn = nextTurn(plan, verbPhase([command?.name, command?.phase, project]), Math.random)
      plan = drawn.plan
      verb = drawn.verb
      decided.set(key, verb)
    }
    return verb === null ? next(e) : next({ ...e, props: { ...e.props, ...neuroWord(verb) } })
  }).catch(($, e, next) => next(e))
}
