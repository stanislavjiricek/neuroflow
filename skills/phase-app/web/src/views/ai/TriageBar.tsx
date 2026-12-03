// Triage suggestions for the inbox: a background run reads the waiting items and suggests one action
// for each — start it today, snooze, done, plan it on a board, or give it to Claude. The person applies
// or dismisses each; nothing happens on its own.

import { useEffect, useState } from 'preact/hooks'
import { aiApi, type TriageSuggestion } from '../../api/ai'
import type { InboxItem } from '../../api/types'
import { Glyph } from '../../design/Glyph'
import { TRIAGE_WORD } from './ai-model'
import { assignOpen, jobs, suggestTriage } from './ai-store'

export function TriageBar({ items, onDone, onSnooze, onOpen }: {
  items: InboxItem[]
  onDone: (item: InboxItem) => void
  onSnooze: (item: InboxItem) => void
  onOpen: (item: InboxItem) => void
}) {
  const q = aiApi.triage()
  useEffect(() => { void q.load() }, [])
  const [dismissed, setDismissed] = useState<string[]>([])
  const running = q.data.value?.running ?? null
  const busy = !!running && !(jobs.value[running]?.done ?? false)
  const byId = new Map(items.map(i => [i.id, i]))
  const shown = (q.data.value?.suggestions ?? []).filter(s => byId.has(s.id) && !dismissed.includes(s.id))
  const apply = (s: TriageSuggestion) => {
    const item = byId.get(s.id)!
    if (s.action === 'done') onDone(item)
    else if (s.action === 'snooze') onSnooze(item)
    else if (s.action === 'agent' && item.kind === 'assignment' && item.level === 'project' && item.ref) assignOpen.value = { slug: item.ref }
    else onOpen(item)
    setDismissed([...dismissed, s.id])
  }
  if (!items.length) return null
  return (
    <section class="ap-triage" aria-labelledby="ap-triage-head">
      <div class="ap-section__head">
        <h2 class="ap-label" id="ap-triage-head">Suggested by Claude</h2>
        <button type="button" class="ap-btn is-quiet is-small" disabled={busy}
          onClick={() => void suggestTriage(items.map(i => ({ id: i.id, kind: i.kind, title: i.title, detail: i.detail, due: i.due, level: i.level })))}>
          {busy ? 'Reading the notifications…' : shown.length ? 'Suggest again' : 'Suggest how to triage'}
        </button>
      </div>
      {shown.length > 0 && (
        <ul class="ap-triage__list">
          {shown.map(s => (
            <li key={s.id} class="ap-triage__row">
              <Glyph name="next" />
              <span class="ap-triage__text"><b>{TRIAGE_WORD[s.action]}</b>: {byId.get(s.id)!.title}{s.why ? <span class="ap-quiet"> — {s.why}</span> : null}</span>
              <button type="button" class="ap-btn is-small" onClick={() => apply(s)}>Apply</button>
              <button type="button" class="ap-btn is-small is-quiet" onClick={() => setDismissed([...dismissed, s.id])}>Dismiss</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
