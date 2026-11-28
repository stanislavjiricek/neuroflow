// The Sync button and offline (neuroflow-core → Sharing tiers → Egress): one click pulls every
// repository the window shows and sends everything that waits in the flowie and the hives. The
// button names the files it sends, and POST /api/sync/all carries exactly that list, so the click is
// the person's confirmation; a list that changed meanwhile sends nothing. The project is only pulled:
// committing it stays with /git. Offline stops every pull and push until it is switched off.

import { signal } from '@preact/signals'
import { describeError, postJson } from '../api/client'
import type { RepoSync } from '../api/types'
import { api } from './data'
import { toast } from './toasts'

export const syncBusy = signal(false)

/** Every file waiting to leave, per level, as POST /api/sync/all must name it. The project never sends. */
export function waiting(repos: RepoSync[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const r of repos) {
    const level = r.level ?? r.key
    if (level === 'project' || !r.pending?.length) continue
    out[level] = [...r.pending].sort()
  }
  return out
}

export function waitingCount(repos: RepoSync[]): number {
  return Object.values(waiting(repos)).reduce((n, files) => n + files.length, 0)
}

export function isOffline(repos: RepoSync[]): boolean {
  return repos.some(r => r.paused)
}

/** What the button says it does, word for word: what it pulls and every file it sends. */
export function describeSync(repos: RepoSync[]): string {
  const files = Object.entries(waiting(repos)).flatMap(([level, names]) => names.map(n => `${level}: ${n}`))
  if (!files.length) return 'Sync now: pulls everything; nothing waits to be sent'
  const shown = files.slice(0, 12).join(', ') + (files.length > 12 ? `, and ${files.length - 12} more` : '')
  return `Sync now: pulls everything and sends ${files.length} ${files.length === 1 ? 'file' : 'files'}: ${shown}`
}

interface SyncAllResult {
  results: { level: string; pushed: string | null; files: string[]; state?: string; error?: string }[]
  sent: number
  errors: { level: string; error?: string }[]
}

export async function syncNow(): Promise<void> {
  if (syncBusy.value) return
  const sync = api.sync()
  const repos = sync.data.value ?? (await sync.load()) ?? []
  if (isOffline(repos)) {
    toast('The app is offline: go online first')
    return
  }
  syncBusy.value = true
  try {
    const result = await postJson<SyncAllResult>('/api/sync/all', { confirm: true, files: waiting(repos) })
    if (result.errors.length) {
      const first = result.errors[0]!
      toast(`Synced, but ${first.level} did not: ${first.error ?? 'git failed'}`)
    } else {
      toast(result.sent ? `Synced: sent ${result.sent} ${result.sent === 1 ? 'file' : 'files'} and pulled everything` : 'Synced: everything is up to date')
    }
  } catch (e) {
    const text = describeError(e)
    toast(/do not match|differ from/.test(text) ? 'What waits changed just now: look again and press Sync' : `Sync failed: ${text}`)
  } finally {
    syncBusy.value = false
    sync.invalidate()
    void sync.load(true)
  }
}

export async function setOffline(on: boolean): Promise<void> {
  try {
    await postJson('/api/sync/offline', { on })
    toast(on ? 'Offline: nothing is pulled or sent until you go online' : 'Online: syncing again')
  } catch (e) {
    toast(`Could not switch: ${describeError(e)}`)
  } finally {
    api.sync().invalidate()
    void api.sync().load(true)
  }
}
