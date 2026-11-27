// The spinner line on a neuroscience turn, drawn by a surface module (a `Client`) so it can animate on its own frame
// clock: the spike, the verb, the suffix, and the elapsed time Claude Code's own line would show. No `$` here; the
// hooks module (features/spinner.tsx) hands it plain data and re-bases the elapsed time on every redraw.
import type { ClientModule } from 'claude-code'

import { SPIKE_COLOR, SPIKE_FRAME_MS, STILL_TICK_MS, elapsedLabel, spikeGlyph } from '../lib/verbs'
import type { SpikeProps } from '../lib/verbs'

/** The frame shown, and the ticks since the hook last handed an elapsed time (`base`). */
type SpikeState = { frame: number; base: number; ticks: number }

const Spike: ClientModule<SpikeProps, SpikeState> = (props, surface) => {
  const { Box, Text } = surface.elements
  const tickMs = props.still ? STILL_TICK_MS : SPIKE_FRAME_MS
  const state = surface.state
  if (state === undefined) {
    surface.setState({ frame: 0, base: props.elapsedMs, ticks: 0 })
    surface.every(tickMs, () => {
      const now = surface.state
      if (now !== undefined) surface.setState({ frame: now.frame + 1, base: now.base, ticks: now.ticks + 1 })
    })
  } else if (state.base !== props.elapsedMs) {
    surface.setState({ frame: state.frame, base: props.elapsedMs, ticks: 0 })
  }
  const frame = state?.frame ?? 0
  const ticks = state !== undefined && state.base === props.elapsedMs ? state.ticks : 0
  return (
    <Box flexDirection="row">
      <Text color={SPIKE_COLOR}>{spikeGlyph(frame, props.still)}</Text>
      <Text>{` ${props.verb}${props.suffix}`}</Text>
      <Text dimColor>{` (${elapsedLabel(props.elapsedMs + ticks * tickMs)})`}</Text>
    </Box>
  )
}

export default Spike
