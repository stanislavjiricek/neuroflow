// The live ring: the brand ring (design/ring-geometry) at a large size, in the state live is in. It breathes while it
// listens, pulses slowly while it waits for a command, spins its dots while it works and swells with the voice; a red
// dot is a recording. Under reduced motion everything is still and the word beside it says the state.

import { DIAL, PHASES, dot, num, ringArcs } from '../../design/ring-geometry'
import './ring.css'

export type RingState = 'idle' | 'listening' | 'working' | 'done' | 'command' | 'talking'

const LABEL: Record<RingState, string> = {
  idle: 'Not recording', listening: 'Recording', working: 'Working', done: 'Done', command: 'Listening for a command',
  talking: 'Speaking',
}

/** `level` (0..1) swells the voice disc; `rec` adds the recording dot to any state. */
export function LiveRing({ state, level, speaking, rec = state === 'listening', small = false }: {
  state: RingState
  level: number
  speaking: boolean
  rec?: boolean
  small?: boolean
}) {
  const R = DIAL
  const c = R.box / 2
  return (
    <svg class={`ap-livering is-${state}${speaking ? ' is-speaking' : ''}${small ? ' is-small' : ''}`} viewBox={`0 0 ${R.box} ${R.box}`}
      role="img" aria-label={LABEL[state]}>
      <circle class="ap-livering__voice" cx={c} cy={c} r={150} style={{ transform: `scale(${(0.35 + 0.65 * level).toFixed(3)})` }} />
      <g class="ap-livering__turn">
        <path class="ap-livering__line" d={ringArcs(R)} stroke-width={R.ringW * 2} />
        {Array.from({ length: PHASES }, (_, i) => {
          const [x, y] = dot(R, i)
          return <circle key={i} class="ap-livering__dot" cx={num(x)} cy={num(y)} r={i === 0 ? 7 : 4} style={{ animationDelay: `${i * 80}ms` }} />
        })}
      </g>
      {rec && <circle class="ap-livering__rec" cx={c} cy={c - R.r} r={9} />}
    </svg>
  )
}
