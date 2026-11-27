// Live updates: one EventSource on /api/events. An event that carries its change (a card, a repo's
// sync state) is applied in place; one that only names what changed reloads that part. The browser
// reconnects by itself; `live` says whether the stream is open (Health shows it).

import { signal } from '@preact/signals'
import { apiUrl } from '../api/client'
import { boardOf } from '../api/normalize'
import type { AppEvent, Board, InboxItem, RepoSync } from '../api/types'
import { api, boardUrl } from './data'
import { invalidate, query } from './query'
import { removeLocal, upsertLocal } from './tasks'

export const live = signal<'connecting' | 'open' | 'closed'>('connecting')
/** Finished background jobs seen in this window, for the inbox. */
export const jobItems = signal<InboxItem[]>([])

export function applyBoardEvent(board: Board, event: AppEvent & { type: 'board' }): Board | null {
  if ('card' in event && event.card) return upsertLocal(board, boardOf({ cards: [event.card] }).cards[0]!)
  if (event.op === 'remove' && 'slug' in event) return removeLocal(board, event.slug)
  return null
}

export function applySyncEvent(repos: RepoSync[], repo: RepoSync): RepoSync[] {
  const at = repos.findIndex(r => r.key === repo.key || (repo.level !== undefined && r.level === repo.level))
  if (at < 0) return [...repos, repo]
  const next = repos.slice()
  next[at] = { ...repos[at]!, ...repo, key: repos[at]!.key }
  return next
}

export function applyEvent(event: AppEvent): void {
  switch (event.type) {
    case 'board': {
      const q = query<Board>(boardUrl(event.level))
      const board = q.data.value
      const next = board ? applyBoardEvent(board, event) : null
      if (next) q.set(next)
      else q.invalidate()
      api.home().invalidate(false)
      break
    }
    case 'sync': {
      const q = api.sync()
      if (event.repo && q.data.value) q.set(applySyncEvent(q.data.value, event.repo))
      else q.invalidate()
      break
    }
    case 'project':
      api.project().invalidate()
      invalidate('/api/reasoning')
      break
    case 'glia':
      api.glia().invalidate()
      break
    case 'job':
      if (event.state !== 'running') {
        jobItems.value = [
          ...jobItems.value.filter(i => i.id !== `job-${event.id}`),
          {
            id: `job-${event.id}`, kind: 'job', at: new Date().toISOString(), level: event.level,
            title: `${event.state === 'done' ? 'Finished' : 'Failed'}: ${event.title ?? event.id}`,
            priority: event.state === 'failed',
          },
        ]
      }
      break
    default:
      break
  }
}

let source: EventSource | null = null

export function connectEvents(): void {
  if (source || typeof EventSource === 'undefined') return
  source = new EventSource(apiUrl('/api/events'))
  source.onopen = () => {
    live.value = 'open'
  }
  source.onerror = () => {
    live.value = source?.readyState === EventSource.CLOSED ? 'closed' : 'connecting'
  }
  source.onmessage = message => {
    try {
      applyEvent(JSON.parse(message.data as string) as AppEvent)
    } catch {
      // a line the app does not understand changes nothing
    }
  }
}
