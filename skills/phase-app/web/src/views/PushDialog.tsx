// The push dialog (EGRESS-CONFIRM): a write left commits for a shared repository. The dialog lists
// exactly what would leave this machine (the remote, how many commits, every pending file, as
// /api/sync reports them) and its button is the person's explicit yes: POST /api/push
// {level, confirm: true, files} with that very list. "Not now" keeps the commits local; the sync
// ring shows them as ahead.

import { useEffect, useState } from 'preact/hooks'
import { describeError, postJson } from '../api/client'
import type { PendingPush, PushResult, RepoSync } from '../api/types'
import { levelName } from '../api/normalize'
import { Spiking } from '../design/rings'
import { Dialog } from '../shell/Dialog'
import { Kbd } from '../shell/Link'
import { api } from '../store/data'
import { closePush, pushQueue } from '../store/tasks'
import { toast } from '../store/toasts'

export function pendingFor(repos: RepoSync[], level: string): PendingPush | null {
  const repo = repos.find(r => r.level === level || r.key === level)
  if (!repo) return null
  return { level, remote: repo.name ?? level, ahead: repo.ahead, files: [...(repo.pending ?? [])].sort() }
}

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
    const sync = api.sync()
    void sync.load(true).then(repos => {
      if (sync.error.value) setError(sync.error.value)
      else setPending(pendingFor(repos ?? [], level) ?? { level, remote: levelName(level, ctx?.hives), ahead: 0, files: [] })
    })
  }, [level])

  const push = async () => {
    if (!pending) return
    setBusy(true)
    try {
      const result = await postJson<PushResult>('/api/push', { level, confirm: true, files: pending.files })
      if (result.error) throw new Error(`git could not push: ${result.error}`)
      closePush(level)
      api.sync().invalidate()
      toast(result.pushed ? `Pushed ${pending.files.length} ${pending.files.length === 1 ? 'file' : 'files'} to ${pending.remote}` : `Nothing was waiting for ${pending.remote}`)
    } catch (e) {
      setError(describeError(e))
      setBusy(false)
      api.sync().invalidate()
    }
  }

  const name = levelName(level, ctx?.hives)
  const files = pending?.files ?? []
  const commits = pending?.ahead ?? 0
  return (
    <div class="ap-push__body">
      <h2 class="ap-h2">Push to {pending?.remote ?? name}?</h2>
      <p class="ap-push__lead">This change is committed on this machine. Pushing shares it with everyone who has {name}. Nothing leaves until you press Push.</p>
      {!pending && !error && <div class="ap-loading"><Spiking label="Reading what would leave" /> Reading what would leave…</div>}
      {pending && files.length === 0 && <p class="ap-quiet">Nothing is waiting: it was pushed already.</p>}
      {pending && files.length > 0 && (
        <>
          <p class="ap-push__count"><span class="ap-num">{commits}</span> {commits === 1 ? 'commit' : 'commits'} ahead of {pending.remote}</p>
          <h3 class="ap-label">{files.length} {files.length === 1 ? 'file' : 'files'} would leave</h3>
          <ul class="ap-push__list is-files">{files.map(f => <li key={f} class="ap-mono">{f}</li>)}</ul>
        </>
      )}
      {error && <p class="ap-error" role="alert">{error}</p>}
      <div class="ap-push__foot">
        <button type="button" class="ap-btn is-quiet ap-push__later" onClick={() => closePush(level)}>Not now <Kbd keys="escape" /></button>
        <button type="button" class="ap-btn is-strong" disabled={!pending || files.length === 0 || busy} onClick={() => void push()}>
          {busy ? 'Pushing…' : `Push ${files.length} ${files.length === 1 ? 'file' : 'files'} to ${pending?.remote ?? name}`}
        </button>
      </div>
    </div>
  )
}
