// Notifications: an in-app center, and desktop notifications through the browser's Notification API.
//
// The browser's permission is asked only from a click ("Enable notifications" in the header or Settings), as
// browsers require. The person's choice (on or off, and a switch per kind) is kept in flowie/app/settings.json
// (`notifications`), so it follows them to every machine; the permission itself belongs to each browser.
// Notices come from the live event stream while the app is open, in a background tab as well: a chat line that
// mentions the person, another person's chat line, a card newly theirs, a conflict that needs them, a failed glia
// run; and from a timer for a meeting that starts in ten minutes. A desktop notification pops up only while the
// app is not in front; the center keeps every notice of this window either way.

import { computed, signal } from '@preact/signals'
import { getJson } from '../../api/client'
import type { AppEvent, GliaStatus, RepoSync } from '../../api/types'
import { levelName } from '../../api/normalize'
import { href, navigate } from '../../router'
import { api } from '../../store/data'
import { onEvent } from '../../store/events'
import { appSettings, saveApp } from '../../store/settings'
import { toast } from '../../store/toasts'
import {
  chatNotices, failedRuns, kindOn, newlyAssigned, ownedOpen, startingSoon, type Notice,
} from './team-model'
import type { ChatEvent, NotifyKind, NotifySettings } from './types'

export type Permission = 'default' | 'granted' | 'denied' | 'unsupported'

function supported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window
}

function fromBrowser(): Permission {
  if (!supported()) return 'unsupported'
  const p = Notification.permission
  return p === 'granted' || p === 'denied' ? p : 'default'
}

/** The browser's answer for this page. */
export const permission = signal<Permission>(fromBrowser())
/** The last ask ended without an answer (the question was closed, or the browser did not show it). */
export const dismissed = signal(false)

/** Reads the permission through the Permissions API where there is one (it also reports later changes). */
export async function refreshPermission(): Promise<Permission> {
  if (!supported()) return (permission.value = 'unsupported')
  try {
    const status = await navigator.permissions?.query({ name: 'notifications' as PermissionName })
    if (status) {
      const map = (s: PermissionState): Permission => (s === 'granted' ? 'granted' : s === 'denied' ? 'denied' : 'default')
      permission.value = map(status.state)
      status.onchange = () => {
        permission.value = map(status.state)
      }
      return permission.value
    }
  } catch {
    // no Permissions API for notifications here: Notification.permission is the answer
  }
  return (permission.value = fromBrowser())
}

export const notifySettings = computed<NotifySettings>(() => appSettings.value.notifications ?? {})
/** Desktop notifications pop up: the browser allows them and the person turned them on. */
export const desktopOn = computed(() => permission.value === 'granted' && notifySettings.value.enabled === true)

export function saveNotify(patch: NotifySettings): Promise<unknown> {
  const current = notifySettings.value
  return saveApp({ notifications: { ...current, ...patch, kinds: { ...current.kinds, ...patch.kinds } } })
}

export function setKind(kind: NotifyKind, on: boolean): Promise<unknown> {
  return saveNotify({ kinds: { [kind]: on } })
}

/**
 * Asks the browser for permission. Call it straight from a click: browsers show the question only for a
 * person's gesture. Granted, it turns notifications on in the person's settings.
 */
export function enableNotifications(): Promise<Permission> {
  if (!supported()) {
    permission.value = 'unsupported'
    return Promise.resolve('unsupported')
  }
  if (permission.value === 'granted') {
    dismissed.value = false
    void saveNotify({ enabled: true })
    return Promise.resolve('granted')
  }
  let request: Promise<NotificationPermission>
  try {
    request = Promise.resolve(Notification.requestPermission())
  } catch {
    request = new Promise(resolve => void Notification.requestPermission(resolve)) // older Safari: the callback form
  }
  return request.then(result => {
    const p: Permission = result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'default'
    permission.value = p
    dismissed.value = p === 'default'
    if (p === 'granted') void saveNotify({ enabled: true })
    return p
  }, () => permission.value)
}

export function disableNotifications(): Promise<unknown> {
  return saveNotify({ enabled: false })
}

// ── the center ──────────────────────────────────────────────────────────────────────────────────

export interface CenterItem extends Notice {
  read: boolean
}

export const center = signal<CenterItem[]>([])
export const unread = computed(() => center.value.filter(n => !n.read).length)

export function markAllRead(): void {
  if (center.value.some(n => !n.read)) center.value = center.value.map(n => ({ ...n, read: true }))
}

export function clearCenter(): void {
  center.value = []
}

/** Whether a desktop notification should pop up now: only while the app is not in front. */
export function appInBack(doc: Document = document): boolean {
  return doc.visibilityState === 'hidden' || !doc.hasFocus()
}

/** Shows one desktop notification; false when the browser refused. */
export function showDesktop(title: string, body: string, tag: string, to?: string): boolean {
  if (!supported()) return false
  try {
    const note = new Notification(title, { body, tag })
    note.onclick = () => {
      window.focus()
      if (to) navigate(href(to))
      note.close()
    }
    return true
  } catch {
    // some browsers (Android) allow notifications only from a service worker
    void navigator.serviceWorker?.getRegistration().then(reg => reg?.showNotification(title, { body, tag }))
    return false
  }
}

/** A notice: into the center when its kind is on; and onto the desktop as well when that is on and the app is in the back. */
export function deliver(notice: Notice, doc: Document = document): void {
  if (api.context().data.value?.screen) return // a shared screen shows nobody's notices
  const settings = notifySettings.value
  if (!kindOn(settings, notice.kind)) return
  if (center.value.some(n => n.id === notice.id)) return
  center.value = [{ ...notice, read: false }, ...center.value].slice(0, 100)
  if (desktopOn.value && appInBack(doc)) showDesktop(notice.title, notice.body, notice.id, notice.to)
}

export function sendTest(): void {
  if (permission.value !== 'granted') {
    toast('This browser does not allow notifications from the app yet: enable them first', { kind: 'error' })
    return
  }
  showDesktop('neuroflow', 'Notifications work: this is how an alert from the app looks.', `test-${Date.now()}`, '/notifications')
  toast('Sent a test notification')
}

// ── where notices come from ─────────────────────────────────────────────────────────────────────

const syncStates = new Map<string, string>()
const gliaSeen = new Set<string>()
let gliaSeeded = false

function hiveName(level: string): string {
  return levelName(level, api.context().data.value?.hives ?? [])
}

async function onBoard(level: string): Promise<void> {
  if (level === 'flowie') return // the flowie board is all the person's own
  const handle = api.context().data.value?.handle
  const q = api.board(level)
  const before = q.data.value
  if (!before || !handle) return
  const owned = ownedOpen(before, handle)
  const after = await q.load()
  for (const [slug, title] of newlyAssigned(owned, ownedOpen(after ?? before, handle))) {
    deliver({
      id: `assigned:${level}:${slug}:${Date.now()}`, kind: 'assigned', title: `Assigned to you: ${title}`,
      body: `On the ${levelName(level, api.context().data.value?.hives ?? [])} board`, to: `/board?level=${encodeURIComponent(level)}`,
      at: new Date().toISOString(),
    })
  }
}

function onSync(event: Partial<RepoSync> & { level: string }): void {
  const key = event.level
  const before = syncStates.get(key)
  if (event.state) syncStates.set(key, event.state)
  if (event.state === 'needs-you' && before !== 'needs-you') {
    deliver({
      id: `conflict:${key}:${event.conflict?.at ?? Date.now()}`, kind: 'conflict', title: `${hiveName(key)} needs you`,
      body: event.conflict?.reason ?? 'The sync could not merge on its own.', to: '/health', at: new Date().toISOString(),
    })
  }
}

async function onGlia(): Promise<void> {
  const status = await api.glia().load()
  const runs = (status as GliaStatus | undefined)?.recent
  if (!gliaSeeded) {
    for (const r of runs ?? []) gliaSeen.add(`${r.rule}@${r.at}`)
    gliaSeeded = true
    return
  }
  for (const run of failedRuns(runs, gliaSeen)) {
    gliaSeen.add(`${run.rule}@${run.at}`)
    deliver({
      id: `glia:${run.rule}@${run.at}`, kind: 'glia', title: `glia: ${run.rule} failed`,
      body: run.error ?? 'Open glia to see what went wrong.', to: '/health', at: run.at,
    })
  }
}

export function handleEvent(event: AppEvent): void {
  switch (event.type) {
    case 'chat': {
      const handle = api.context().data.value?.handle
      for (const notice of chatNotices(event as unknown as ChatEvent, handle, hiveName)) deliver(notice)
      break
    }
    case 'board':
      void onBoard(event.level)
      break
    case 'sync':
      onSync(event as Partial<RepoSync> & { level: string })
      break
    case 'glia':
      void onGlia()
      break
    default:
      break
  }
}

/** Meetings that start in the next ten minutes, checked once a minute at every level the window shows. */
export async function checkMeetings(now: Date = new Date()): Promise<void> {
  const ctx = api.context().data.value
  if (!ctx || ctx.screen) return
  const levels = [...(ctx.project ? ['project'] : []), ...(ctx.flowie ? ['flowie'] : []), ...ctx.hives.map(h => (h.key.startsWith('hive:') ? h.key : `hive:${h.key}`))]
  for (const level of levels) {
    let meetings: { title?: string; date: string | null; file?: string }[] = []
    try {
      meetings = (await getJson<{ meetings?: typeof meetings }>(`/api/meetings?level=${encodeURIComponent(level)}`)).meetings ?? []
    } catch {
      continue
    }
    for (const m of startingSoon(meetings, now)) {
      deliver({
        id: `meeting:${level}:${m.file ?? m.title}:${m.date}`, kind: 'meeting', title: `In 10 minutes: ${m.title ?? 'a meeting'}`,
        body: `${new Date(m.date!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${levelName(level, ctx.hives)}`,
        to: '/meetings', at: now.toISOString(),
      })
    }
  }
}

let started = false

export function startNotifications(): void {
  if (started || typeof window === 'undefined') return
  started = true
  void refreshPermission()
  onEvent(handleEvent)
  void api.sync().load().then(repos => {
    for (const r of repos ?? []) if (r.level ?? r.key) syncStates.set(r.level ?? r.key, r.state)
  })
  void api.context().load().then(ctx => {
    if (ctx?.project?.glia && !ctx.screen) void onGlia()
    void checkMeetings()
  })
  setInterval(() => void checkMeetings(), 60_000)
}
