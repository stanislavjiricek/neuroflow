// The Team area's two rings, both the one ring at another job (neuroflow-develop → Visual style):
//  - PulseRing: the lab pulse, one dot per day around the ring, its size the whole team's activity that day
//    (four steps and a word; never a person's share);
//  - CelebrationRing: the nineteen dots lighting up one after another when a milestone is reached or a paper
//    goes out. With reduced motion every dot is simply lit.

import { MINI, PHASES, dot, num, ringArcs } from '../../design/ring-geometry'
import { PULSE_WORD, pulseDots } from './team-model'
import type { Pulse } from './types'

export function PulseRing({ pulse, size = 200 }: { pulse: Pulse; size?: number }) {
  const dots = pulseDots(pulse)
  const today = pulse.days.at(-1)
  const label = `The team's activity per day, ${pulse.from} to ${pulse.to}: ${pulse.total} changes in all; today ${PULSE_WORD[today?.level ?? 0]}`
  return (
    <svg class="ap-pulse" viewBox="0 0 200 200" width={size} height={size} role="img" aria-label={label}>
      <circle class="ap-pulse__line" cx="100" cy="100" r="78" />
      {dots.map((d, i) => (
        <circle key={d.date} class={`ap-pulse__dot is-${d.level}${i === dots.length - 1 ? ' is-today' : ''}`} cx={d.x} cy={d.y} r={d.r}>
          <title>{`${d.date}: ${d.count} ${d.count === 1 ? 'change' : 'changes'} (${PULSE_WORD[d.level as 0]})`}</title>
        </circle>
      ))}
    </svg>
  )
}

export function CelebrationRing({ size = 72 }: { size?: number }) {
  const R = MINI
  return (
    <svg class="ap-celebrate" viewBox={`0 0 ${R.box} ${R.box}`} width={size} height={size} aria-hidden="true">
      <path class="ap-celebrate__line" d={ringArcs({ ...R, topR: R.dotR })} stroke-width={R.ringW} />
      {Array.from({ length: PHASES }, (_, i) => {
        const [x, y] = dot(R, i)
        return <circle key={i} class="ap-celebrate__dot" cx={num(x)} cy={num(y)} r={i === 0 ? R.topR : R.dotR} style={{ animationDelay: `${i * 70}ms` }} />
      })}
    </svg>
  )
}
