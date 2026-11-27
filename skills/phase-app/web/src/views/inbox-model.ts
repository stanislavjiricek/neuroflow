// Inbox to zero: what waits for the person, from four sources. Assignments are open tasks of theirs
// that have not started (inbox or ready) on the shared boards; mentions come from the flowie's
// app/inbox.jsonl; finished jobs from live events; conflicts from the sync engine's "needs you".
// Done and snoozed state lives in flowie app/settings.json (`inbox`), so it follows the person.

import { computed } from '@preact/signals'
import type { Board, InboxItem, RepoSync } from '../api/types'
import { todayIso, urgency } from '../lib/dates'
import { api, boardLevels } from '../store/data'
import { jobItems } from '../store/events'
import { appSettings } from '../store/settings'

export function assignments(boards: Record<string, Board | undefined>, handle: string, today: string): InboxItem[] {
  const out: InboxItem[] = []
  for (const [level, board] of Object.entries(boards)) {
    if (!board || level === 'flowie') continue
    for (const card of board.cards) {
      if (card.owner !== handle || !['inbox', 'ready'].includes(card.column)) continue
      out.push({
        id: `assign:${level}:${card.slug}`, kind: 'assignment', title: card.title, level, ref: card.slug,
        at: card.updated ?? today, due: card.due,
        detail: card.due ? undefined : `waiting in ${card.column}`,
      })
    }
  }
  return out
}

export function conflicts(repos: RepoSync[]): InboxItem[] {
  return repos.filter(r => r.state === 'needs-you').map(r => ({
    id: `conflict:${r.key}`, kind: 'conflict' as const, title: `${r.name ?? r.key} needs you`,
    detail: 'The sync could not merge on its own. Open Health to resolve it.', level: r.level, at: r.last ?? '', priority: true,
  }))
}

export function isPriority(item: InboxItem, today: string): boolean {
  if (item.priority || item.kind === 'conflict') return true
  if (item.due) {
    const u = urgency(item.due, today)
    return u === 'overdue' || u === 'soon'
  }
  return false
}

export function visible(items: InboxItem[], state: { done: string[]; snoozed: Record<string, string> } | undefined, now: Date): InboxItem[] {
  const done = new Set(state?.done ?? [])
  const snoozed = state?.snoozed ?? {}
  const seen = new Set<string>()
  return items.filter(item => {
    if (seen.has(item.id) || done.has(item.id)) return false
    seen.add(item.id)
    const until = snoozed[item.id]
    return !(until && new Date(until).getTime() > now.getTime())
  })
}

/** Snoozed until tomorrow at 08:00 local time. */
export function snoozeUntil(now: Date): string {
  const t = new Date(now)
  t.setDate(t.getDate() + 1)
  t.setHours(8, 0, 0, 0)
  return t.toISOString()
}

export const inboxItems = computed<InboxItem[]>(() => {
  const ctx = api.context().data.value
  if (!ctx || ctx.screen) return []
  const today = todayIso()
  const boards: Record<string, Board | undefined> = {}
  for (const level of boardLevels(ctx, api.project().data.value)) boards[level] = api.board(level).data.value
  const all = [
    ...conflicts(api.sync().data.value ?? []),
    ...(api.inbox().data.value ?? []),
    ...jobItems.value,
    ...assignments(boards, ctx.handle, today),
  ]
  return visible(all, appSettings.value.inbox, new Date())
})

export const inboxCount = computed(() => inboxItems.value.length)
