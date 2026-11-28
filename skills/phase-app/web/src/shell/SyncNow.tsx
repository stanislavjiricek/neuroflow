// The Sync button in the header: Sync (with the count of files waiting to be sent) or, while the
// app is offline, Go online. store/syncnow.ts holds what it does. The button's name is what it shows
// ("Sync", "Sync 2"); its description names every file a press sends, for screen readers and as its
// tooltip.

import type { RepoSync } from '../api/types'
import { describeSync, isOffline, setOffline, syncBusy, syncNow, waitingCount } from '../store/syncnow'

export function SyncNow({ repos }: { repos: RepoSync[] }) {
  if (!repos.length) return null
  if (isOffline(repos)) {
    return (
      <button type="button" class="ap-btn is-small ap-syncnow is-offline" onClick={() => void setOffline(false)}
        title="Offline: nothing is pulled or sent. Go online">
        Go online
      </button>
    )
  }
  const n = waitingCount(repos)
  const busy = syncBusy.value
  const text = describeSync(repos)
  return (
    <>
      <button type="button" class="ap-btn is-small ap-syncnow" onClick={() => void syncNow()} disabled={busy}
        aria-describedby="ap-syncnow-what" title={`${text} (Shift+S)`} aria-keyshortcuts="Shift+S">
        {busy ? 'Syncing…' : 'Sync'}
        {!busy && n > 0 && <span class="ap-count">{n}</span>}
      </button>
      <span id="ap-syncnow-what" class="ap-sr" hidden>{text}</span>
    </>
  )
}
