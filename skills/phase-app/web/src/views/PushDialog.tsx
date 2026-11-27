// The push dialog (EGRESS-CONFIRM): a write left commits for a shared repository. The dialog lists
// exactly what would leave this machine (the remote, every commit, every file) and its button is the
// person's explicit yes: POST /api/push {level, confirm: true, files}. "Not now" keeps the commits
// local; the sync ring shows them as ahead.

import { useEffect, useState } from 'preact/hooks'
import { describeError, getJson, postJson } from '../api/client'
import type { PendingPush, PushResult } from '../api/types'
import { levelName } from '../api/normalize'
import { Spiking } from '../design/rings'
import { Dialog } from '../shell/Dialog'
import { Kbd } from '../shell/Link'
import { api } from '../store/data'
import { closePush, pushQueue } from '../store/tasks'
import { toast } from '../store/toasts'

export function PushDialog() {
  const level = pushQueue.value[0] ?? null
  return (
    <Dialog open={level !== null} onClose={() => level && closePush(level)} label="Push to the shared repository" class="ap-push" focus=".ap-push__later">
      {level && <PushBody key={level} level={level} />}
    </Dialog>
  )
}

function PushBody({ level }: { level: string }) {
  const ctx = api.context().data.value
  const [pending, setPending] = useState<PendingPush | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    getJson<PendingPush>(`/api/push?level=${encodeURIComponent(level)}`).then(setPending, e => setError(describeError(e)))
  }, [level])

  const push = async () => {
    if (!pending) return
    setBusy(true)
    try {
      const result = await postJson<PushResult>('/api/push', { level, confirm: true, files: pending.files })
      closePush(level)
      api.sync().invalidate()
      toast(`Pushed ${result.commits ?? pending.commits.length} ${pending.commits.length === 1 ? 'commit' : 'commits'} to ${pending.remote}`)
    } catch (e) {
      setError(describeError(e))
      setBusy(false)
    }
  }

  const name = levelName(level, ctx?.hives)
  const count = pending?.commits.length ?? 0
  return (
    <div class="ap-push__body">
      <h2 class="ap-h2">Push to {pending?.remote ?? name}?</h2>
      <p class="ap-push__lead">This change is committed on this machine. Pushing shares it with everyone who has {name}. Nothing leaves until you press Push.</p>
      {!pending && !error && <div class="ap-loading"><Spiking label="Reading what would leave" /> Reading what would leave…</div>}
      {pending && count === 0 && <p class="ap-quiet">Nothing is waiting: it was pushed already.</p>}
      {pending && count > 0 && (
        <>
          <h3 class="ap-label">{count} {count === 1 ? 'commit' : 'commits'}</h3>
          <ul class="ap-push__list">{pending.commits.map(c => <li key={c.sha}><span class="ap-mono">{c.sha.slice(0, 7)}</span> {c.subject}</li>)}</ul>
          <h3 class="ap-label">{pending.files.length} {pending.files.length === 1 ? 'file' : 'files'}</h3>
          <ul class="ap-push__list is-files">{pending.files.map(f => <li key={f} class="ap-mono">{f}</li>)}</ul>
        </>
      )}
      {error && <p class="ap-error" role="alert">{error}</p>}
      <div class="ap-push__foot">
        <button type="button" class="ap-btn is-quiet ap-push__later" onClick={() => closePush(level)}>Not now <Kbd keys="escape" /></button>
        <button type="button" class="ap-btn is-strong" disabled={!pending || count === 0 || busy} onClick={() => void push()}>
          {busy ? 'Pushing…' : `Push ${count} ${count === 1 ? 'commit' : 'commits'} to ${pending?.remote ?? name}`}
        </button>
      </div>
    </div>
  )
}
