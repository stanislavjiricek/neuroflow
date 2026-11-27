// Neuroscience verbs for Claude Code's spinner — pure functions, no `$` (features/spinner.tsx hands them to the line).
//
// Turns alternate 1:1: one keeps Claude Code's own word, the next a neuroscience verb in neuroflow's own look:
// lowercase, like the wordmark, and a wave (`~`) where Claude Code draws its ellipsis (`spiking ~` beside `Sauteing…`).
// Only the word is rewritten, so Claude Code keeps its star, its animation and its stats (elapsed time, tokens,
// effort), which no prop of the Spinner site carries. Verbs come from shuffle bags, so none repeats within a round. A
// phase with groups of its own draws FAVOURED_SHARE of the verbs from them and the rest from the others; without one,
// each of the four groups gets the same share.

/** The four groups the verbs come in. */
export type VerbGroup = 'neuron' | 'signal' | 'statistics' | 'memory'

export const VERB_GROUPS: readonly VerbGroup[] = ['neuron', 'signal', 'statistics', 'memory']

/** The verbs, by group: neuron, signal and dynamics, statistics and ML, memory. */
export const NEURO_VERBS: Readonly<Record<VerbGroup, readonly string[]>> = {
  neuron: [
    'firing', 'spiking', 'bursting', 'depolarizing', 'hyperpolarizing', 'myelinating', 'synapsing', 'potentiating',
    'inhibiting', 'gating', 'pruning', 'sprouting', 'rewiring', 'habituating',
  ],
  signal: [
    'oscillating', 'fluctuating', 'flowing', 'resonating', 'entraining', 'phase-locking', 'synchronizing', 'bifurcating',
    'propagating', 'integrating', 'filtering', 'epoching', 're-referencing', 'detrending', 'convolving', 'band-passing',
  ],
  statistics: [
    'regressing', 'fitting', 'overfitting', 'bootstrapping', 'permuting', 'cross-validating', 'backpropagating',
    'sigmoiding', 'ReLU-ing', 'softmaxing', 'saturating', 'XORing', 'annealing', 'simulating', 'decoding', 'thresholding',
  ],
  memory: ['consolidating', 'replaying', 'dreaming', 'encoding'],
}

export const ALL_VERBS: readonly string[] = VERB_GROUPS.flatMap(group => NEURO_VERBS[group])

/** The share of verbs a phase with groups of its own draws from them; the rest come from the other groups. */
export const FAVOURED_SHARE = 0.7

/** The groups a phase (or `wiki`) favours; one regex per row, first match wins. */
const FAVOURS: readonly { match: RegExp; groups: readonly VerbGroup[] }[] = [
  { match: /^(data|data-preprocess)$/, groups: ['signal'] },
  { match: /^data-analyze$/, groups: ['statistics'] },
  { match: /^brain-(build|run|optimize)$/, groups: ['neuron', 'signal'] },
  { match: /^(ideation|paper|wiki)$/, groups: ['memory', 'neuron'] },
]

/** The groups a phase favours, or null: a phase without groups of its own, or none at all (every group alike). */
export const favouredGroups = (phase: string | null | undefined): readonly VerbGroup[] | null =>
  phase === null || phase === undefined ? null : (FAVOURS.find(row => row.match.test(phase))?.groups ?? null)

/**
 * Which phase weights the verbs: the first of the candidates that favours groups (the running command's name — `wiki`
 * is a command, not a phase —, its phase, the project's active phase), else none.
 */
export const verbPhase = (candidates: readonly (string | null | undefined)[]): string | null =>
  candidates.find((name): name is string => favouredGroups(name) !== null) ?? null

/** Numbers in [0, 1): Math.random in the mod, a seeded generator in tests. */
export type Random = () => number

/** What is left of each pool's current round (each pool a shuffle bag), and the verb drawn last. */
export type VerbBag = { key: string; pools: Readonly<Record<string, readonly string[]>>; last: string | null }

/** Where the alternation stands: the next slot (even: Claude Code's word, odd: a neuroscience verb) and the bags. */
export type SpinnerPlan = { slot: number; bag: VerbBag }

export const newPlan = (): SpinnerPlan => ({ slot: 0, bag: { key: '', pools: {}, last: null } })

/** The pools a phase draws from, each with its share: favoured and the rest, or the four groups alike. */
const poolsFor = (groups: readonly VerbGroup[] | null): readonly { name: string; share: number; verbs: readonly string[] }[] =>
  groups === null
    ? VERB_GROUPS.map(group => ({ name: group, share: 1 / VERB_GROUPS.length, verbs: NEURO_VERBS[group] }))
    : [
        { name: 'favoured', share: FAVOURED_SHARE, verbs: groups.flatMap(group => NEURO_VERBS[group]) },
        { name: 'rest', share: 1 - FAVOURED_SHARE, verbs: VERB_GROUPS.filter(group => !groups.includes(group)).flatMap(group => NEURO_VERBS[group]) },
      ]

const shuffle = (items: readonly string[], random: Random): string[] => {
  const out = [...items]
  for (let at = out.length - 1; at > 0; at -= 1) {
    const other = Math.floor(random() * (at + 1))
    const here = out[at]
    const there = out[other]
    if (here === undefined || there === undefined) continue
    out[at] = there
    out[other] = here
  }
  return out
}

/**
 * Draws one verb for the phase: a pool by its share, then the pool's next verb. Each pool is a shuffle bag: no verb
 * comes twice before the pool's round is over, and a new round never starts with the verb drawn last. A phase change
 * starts new bags.
 */
export const drawVerb = (bag: VerbBag, phase: string | null, random: Random): { verb: string; bag: VerbBag } => {
  const groups = favouredGroups(phase)
  const key = groups === null ? 'all' : groups.join('+')
  const current: VerbBag = bag.key === key ? bag : { key, pools: {}, last: bag.last }
  const pools = poolsFor(groups)
  const roll = random()
  let edge = 0
  const pool = pools.find(item => roll < (edge += item.share)) ?? pools[pools.length - 1]
  if (pool === undefined) return { verb: ALL_VERBS[0] ?? 'firing', bag: current }
  const left = current.pools[pool.name] ?? []
  let round = left.length > 0 ? [...left] : shuffle(pool.verbs, random)
  if (left.length === 0 && round.length > 1 && round[0] === current.last) round = [...round.slice(1), ...round.slice(0, 1)]
  const [verb, ...rest] = round
  const chosen = verb ?? ALL_VERBS[0] ?? 'firing'
  return { verb: chosen, bag: { key, pools: { ...current.pools, [pool.name]: rest }, last: chosen } }
}

/** The next turn's spinner: null keeps Claude Code's word, a string is the neuroscience verb to show. Strictly 1:1. */
export const nextTurn = (plan: SpinnerPlan, phase: string | null, random: Random): { plan: SpinnerPlan; verb: string | null } => {
  if (plan.slot % 2 === 0) return { plan: { ...plan, slot: plan.slot + 1 }, verb: null }
  const drawn = drawVerb(plan.bag, phase, random)
  return { plan: { slot: plan.slot + 1, bag: drawn.bag }, verb: drawn.verb }
}

/** What follows a neuroscience verb in place of Claude Code's ellipsis: a wave, static and one cell (`spiking ~`). */
export const VERB_SUFFIX = ' ~'

/** The Spinner props a neuroscience turn rewrites: the lowercase verb and the wave. Nothing else of the line. */
export const neuroWord = (verb: string): { word: string; suffix: string } => ({ word: verb, suffix: VERB_SUFFIX })
