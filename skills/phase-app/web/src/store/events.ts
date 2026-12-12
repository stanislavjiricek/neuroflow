// Live updates: one EventSource on /api/events. The server names what changed; the app applies what
// it can in place (a removed card, a repository's whole sync state) and rereads the rest. The stream
// opens with `ready`, which gives this window its client id for POST /api/visibility. The browser
// reconnects by itself (the server replays from Last-Event-ID); `live` says whether it is open.

import { signal } from '@preact/signals'
import { apiUrl, postJson } from '../api/client'
import { repoOf } from '../api/normalize'
import type { AppEvent, Board, InboxItem, RepoSync } from '../api/types'
import { api, boardUrl } from './data'
import { invalidate, query } from './query'
import { removeLocal } from './tasks'
import { refreshAfter } from '../views/knowledge/data'

export const live = signal<'connecting' | 'open' | 'closed'>('connecting')
/** Finished background jobs seen in this window, for the Notifications page. */
export const jobItems = signal<InboxItem[]>([])

/** Removes what the event says was removed; null when cards changed and the board must be reread. */
export function applyBoardEvent(board: Board, event: AppEvent & { type: 'board' }): Board | null {
  let next = board
  for (const slug of event.removed ?? []) next = removeLocal(next, slug)
  return event.changed?.length ? null : next
}

export function applySyncEvent(repos: RepoSync[], repo: RepoSync): RepoSync[] {
  const at = repos.findIndex(r => r.key === repo.key || (repo.level !== undefined && r.level === repo.level))
  if (at < 0) return [...repos, repo]
  const next = repos.slice()
  next[at] = { ...repos[at]!, ...repo, key: repos[at]!.key }
  return next
}

export function applyEvent(event: AppEvent): void {
  refreshAfter(event.type) // the knowledge views' reads (wiki, glia, paper, release…)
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
      if (q.data.value && event.state) q.set(applySyncEvent(q.data.value, repoOf(event as RepoSync)))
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
    case 'settings':
      api.settings().invalidate()
      break
    case 'meeting':
      invalidate('/api/meetings')
      break
    case 'presence':
      invalidate('/api/presence')
      break
    case 'machines': // a probe of another machine answered or changed: its card and its rows in the command centre
      invalidate('/api/machines')
      invalidate('/api/ai/centre')
      break
    case 'glias': // a glia's repository moved (a fetch, a task sent): its card and its rows in the command centre
      invalidate('/api/glias')
      invalidate('/api/ai/centre')
      break
    case 'audio': // neuroflow live: a chunk transcribed, a tick, an answer, a name, the final pass (app_area_audio.py)
      invalidate(`/api/audio/session?id=${encodeURIComponent(event.session)}`)
      // what the extractor found: redrawn by its own event, never waiting for the next line (#305)
      if (event.segments === undefined || event.extract !== undefined) invalidate(`/api/audio/live?id=${encodeURIComponent(event.session)}`)
      if (event.answered || event.extract !== undefined || event.final !== undefined) invalidate('/api/meetings/live')
      break
    case 'voice': // this machine's voice settings changed (another window, the terminal)
      invalidate('/api/voice/')
      break
    case 'job':
      invalidate('/api/ai/') // the AI area: threads, the agent's queue, triage
      if (event.state === 'done') {
        const failed = (event.code ?? 0) !== 0
        jobItems.value = [
          ...jobItems.value.filter(i => i.id !== `job-${event.job}`),
          {
            id: `job-${event.job}`, kind: 'job', at: new Date().toISOString(),
            title: `${failed ? 'A background run failed' : 'A background run finished'}${event.thread ? `: ${event.thread}` : ''}`,
            priority: failed,
          },
        ]
      }
      break
    default:
      break
  }
}

/** Areas that react to events of their own (the Team area's notifications); each gets every event after the app applied it. */
const areaListeners = new Set<(event: AppEvent) => void>()

export function onEvent(listener: (event: AppEvent) => void): () => void {
  areaListeners.add(listener)
  return () => areaListeners.delete(listener)
}

let source: EventSource | null = null

export function connectEvents(): void {
  if (source || typeof EventSource === 'undefined') return
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const base = apiUrl('/api/events', undefined, true)
  source = new EventSource(hidden ? `${base}${base.includes('?') ? '&' : '?'}visible=0` : base)
  source.onopen = () => {
    live.value = 'open'
  }
  source.onerror = () => {
    live.value = source?.readyState === EventSource.CLOSED ? 'closed' : 'connecting'
  }
  const onData = (message: MessageEvent) => {
    let event: AppEvent | { type: 'ready'; client: string }
    try {
      event = JSON.parse(message.data as string) as AppEvent | { type: 'ready'; client: string }
    } catch {
      return // a line the app does not understand changes nothing
    }
    if (event.type === 'ready') {
      clientId = (event as { client: string }).client
      reportVisibility()
      return
    }
    applyEvent(event as AppEvent)
    for (const listener of areaListeners) {
      try {
        listener(event as AppEvent)
      } catch {
        // one area's failure never stops the stream
      }
    }
  }
  // the server names its events (`event: ready`, `event: board`, …); unnamed ones arrive as messages
  source.onmessage = onData
  for (const type of EVENT_TYPES) source.addEventListener(type, onData as EventListener)
  document.addEventListener('visibilitychange', reportVisibility)
}

// every type applyEvent handles: the stream names each event by its type, and an unlisted one never arrives
export const EVENT_TYPES = ['ready', 'board', 'meeting', 'wiki', 'glia', 'project', 'sync', 'presence', 'chat', 'job', 'settings', 'news',
  'machines', 'glias', 'audio', 'voice'] as const

/** This window's id on the event stream, from its `ready` event. */
let clientId: string | null = null

/** Tells the server whether this window is visible, so the sync engine polls fast only then. */
export function reportVisibility(): void {
  if (!clientId) return
  void postJson('/api/visibility', { client: clientId, visible: document.visibilityState !== 'hidden' }).catch(() => undefined)
}
