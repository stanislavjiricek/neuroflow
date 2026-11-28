// The phase ring: nineteen dots on a thin circle with the landing page's ticks (the DIAL geometry of
// brand_assets.py), the current phase at the top. Each dot wears its state from the legend: ◉ current,
// ● visited, → recommended next, ○ not started. When the project's current phase changes the ring
// turns, the short way round, until the new current phase sits at the top.
//
// It is a radio group: Tab reaches the selected dot, the arrow keys and h/l move round the ring,
// Enter or Space picks. A click picks too. The centre names the phase under the pointer or focus.

import { useMemo, useRef, useState } from 'preact/hooks'
import { DIAL, dot, nearestTurn, num, ringArcs, tickPath, turnToTop, TICK_ALPHA, RING_ALPHA } from './ring-geometry'
import { PHASE_IDS, STATE_WORD, phaseCommand, type PhaseState } from './phases'

export interface RingPhase {
  id: string
  state: PhaseState
}

interface Props {
  phases: RingPhase[]
  selected: string
  onSelect: (id: string) => void
  /** what the centre says under the name of a phase that is not hovered */
  caption?: (phase: RingPhase) => string
  label?: string
}

const R = DIAL
const C = R.box / 2

function Dot({ state, k, selected }: { state: PhaseState; k: number; selected: boolean }) {
  const [x, y] = dot(R, k)
  const turn = (360 * k) / PHASE_IDS.length
  return (
    <g class={`ap-ring__dot is-${state}${selected ? ' is-selected' : ''}`}>
      {selected && <circle class="ap-ring__halo" cx={num(x)} cy={num(y)} r="13" />}
      {state === 'current' && <>
        <circle class="ap-ring__outer" cx={num(x)} cy={num(y)} r="8.5" />
        <circle class="ap-ring__core" cx={num(x)} cy={num(y)} r="4.5" />
      </>}
      {state === 'visited' && <circle class="ap-ring__core" cx={num(x)} cy={num(y)} r={R.dotR} />}
      {state === 'not-started' && <circle class="ap-ring__open" cx={num(x)} cy={num(y)} r={R.dotR} />}
      {state === 'next' && <>
        <circle class="ap-ring__open is-next" cx={num(x)} cy={num(y)} r={R.dotR + 1} />
        {/* the arrow points along the ring, the way the project travels */}
        <path class="ap-ring__arrow" d="M-4 -15H4M1 -18 4 -15 1 -12" transform={`translate(${num(x)} ${num(y)}) rotate(${num(turn)})`} />
      </>}
    </g>
  )
}

export function PhaseRing({ phases, selected, onSelect, caption, label = 'Phases' }: Props) {
  const byId = useMemo(() => new Map(phases.map(p => [p.id, p])), [phases])
  const ordered: RingPhase[] = PHASE_IDS.map(id => byId.get(id) ?? { id, state: 'not-started' as PhaseState })
  const currentIndex = Math.max(0, ordered.findIndex(p => p.state === 'current'))
  const turnRef = useRef<number | null>(null)
  const target = turnToTop(currentIndex)
  const turn = turnRef.current === null ? target : nearestTurn(turnRef.current, target)
  turnRef.current = turn
  const [hover, setHover] = useState<string | null>(null)
  const groupRef = useRef<SVGGElement>(null)
  const ticks = useMemo(() => tickPath(R), [])
  const arcs = useMemo(() => ringArcs(R), [])

  const shown = ordered.find(p => p.id === (hover ?? selected)) ?? ordered[currentIndex]!
  const shownIndex = PHASE_IDS.indexOf(shown.id as (typeof PHASE_IDS)[number])

  const focusDot = (index: number) => {
    const n = PHASE_IDS.length
    const id = PHASE_IDS[((index % n) + n) % n]!
    onSelect(id)
    requestAnimationFrame(() => groupRef.current?.querySelector<SVGGElement>(`[data-phase="${id}"]`)?.focus())
  }

  const onKey = (event: KeyboardEvent, index: number) => {
    const key = event.key
    if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'l' || key === 'j') focusDot(index + 1)
    else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'h' || key === 'k') focusDot(index - 1)
    else if (key === 'Home') focusDot(currentIndex)
    else if (key === 'Enter' || key === ' ') onSelect(PHASE_IDS[index]!)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div class="ap-ring" data-current={ordered[currentIndex]!.id}>
      <svg viewBox={`0 0 ${R.box} ${R.box}`} class="ap-ring__svg" aria-hidden="false">
        <g
          ref={groupRef}
          class="ap-ring__turn"
          style={{ transform: `rotate(${turn}deg)`, transformOrigin: `${C}px ${C}px` }}
          data-turn={num(turn, 3)}
          role="radiogroup"
          aria-label={label}
        >
          <path class="ap-ring__ticks" d={ticks} stroke-opacity={TICK_ALPHA} />
          <path class="ap-ring__line" d={arcs} stroke-opacity={RING_ALPHA} stroke-width={R.ringW} />
          {ordered.map((p, k) => {
            const [x, y] = dot(R, k)
            const isSelected = p.id === selected
            return (
              <g
                key={p.id}
                data-phase={p.id}
                data-state={p.state}
                class="ap-ring__hit"
                role="radio"
                aria-checked={isSelected}
                aria-label={`${p.id}, ${STATE_WORD[p.state]}`}
                tabindex={isSelected ? 0 : -1}
                onClick={() => onSelect(p.id)}
                onPointerEnter={() => setHover(p.id)}
                onPointerLeave={() => setHover(h => (h === p.id ? null : h))}
                onFocus={() => setHover(null)}
                onKeyDown={e => onKey(e as unknown as KeyboardEvent, k)}
              >
                <circle class="ap-ring__target" cx={num(x)} cy={num(y)} r="17" />
                <circle class="ap-ring__focus" cx={num(x)} cy={num(y)} r="15" />
                <Dot state={p.state} k={k} selected={isSelected} />
              </g>
            )
          })}
        </g>
      </svg>
      <div class="ap-ring__centre" aria-live="polite">
        <div class="ap-ring__count">PHASE {String(shownIndex + 1).padStart(2, '0')} / {PHASE_IDS.length}</div>
        <div class="ap-ring__name">{shown.id}</div>
        <div class="ap-ring__state">{STATE_WORD[shown.state]}{caption ? ` · ${caption(shown)}` : ''}</div>
        <div class="ap-ring__cmd">{phaseCommand(shown.id)}</div>
      </div>
    </div>
  )
}
