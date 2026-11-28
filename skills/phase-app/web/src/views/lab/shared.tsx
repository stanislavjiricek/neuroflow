// What every lab tab uses: one write path (the answer's sync decides whether the push dialog opens),
// the gate line, a state with its glyph and word, and the hive the hive tabs show.

import type { ComponentChildren } from 'preact'
import { describeError } from '../../api/client'
import { lab, type Gate, type LabOverview, type Written } from '../../api/lab'
import { Glyph, type GlyphName } from '../../design/Glyph'
import { api } from '../../store/data'
import { invalidate } from '../../store/query'
import { asksForPush, requestPush } from '../../store/tasks'
import { toast } from '../../store/toasts'

/** Sends one lab write; rereads the lab, opens the push dialog for a pending hive write, says what happened. */
export async function labWrite<T extends Partial<Written>>(request: Promise<T>, done: string, level?: string): Promise<T | null> {
  try {
    const result = await request
    lab.overview().invalidate()
    invalidate('/api/lab/hive')
    if (level && asksForPush(result)) {
      api.sync().invalidate()
      requestPush(level)
    }
    toast(result.sync === 'pending' ? `${done}: waits for your push` : done)
    return result
  } catch (error) {
    toast(describeError(error), { kind: 'error' })
    return null
  }
}

export function State({ glyph, word, warn = false, class: cls }: { glyph: GlyphName; word: ComponentChildren; warn?: boolean; class?: string }) {
  return (
    <span class={`ap-lab-state${warn ? ' is-warn' : ''}${cls ? ` ${cls}` : ''}`}>
      <Glyph name={glyph} />
      <span>{word}</span>
    </span>
  )
}

export function GateLine({ gate }: { gate: Gate }) {
  if (gate.open) {
    const until = gate.state === 'not-applicable' ? 'no approval needed here' : gate.expires ? `approved until ${gate.expires}` : 'approved'
    return <State glyph="visited" word={<>Ethics gate open: {until}{gate.approval_id ? <span class="ap-mono"> · {gate.approval_id}</span> : null}</>} />
  }
  return <State glyph="warn" warn word={<>Ethics gate closed: {gate.reason}</>} />
}

/** The hive the hive tabs show: ?level=, else the first hive of this window. */
export function hiveOf(overview: LabOverview | undefined, level: string | null): string | null {
  if (level && overview?.hives.some(h => h.key === level)) return level
  return overview?.hives[0]?.key ?? null
}

export function NoHive() {
  return (
    <div class="ap-empty">
      <p>Resources, bookings and the people of the lab are shared through a team hive, and this window has none.</p>
      <p class="ap-quiet">Join or set one up with <span class="ap-mono">/neuroflow:hive --init</span> in Claude Code.</p>
    </div>
  )
}
