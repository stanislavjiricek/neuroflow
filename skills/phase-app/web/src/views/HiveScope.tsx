// Which hives the app shows inside a project: by default the project's own (the hive holding its card and every
// hive its hive_repo names); one click shows every hive the person joined, in this window, and another click goes
// back. The choice is the person's `app_hives` in ~/.neuroflow/user.yaml (project | all), so it holds next time.

import { useState } from 'preact/hooks'
import { postJson } from '../api/client'
import type { Context } from '../api/types'
import { invalidate } from '../store/query'
import { api } from '../store/data'
import { toast } from '../store/toasts'

/** One line: why a project shows no hive, how to link one, or how many joined hives are hidden. */
export function hiveScopeText(ctx: Context | null | undefined): string | null {
  const scope = ctx?.hiveScope
  if (!ctx?.project || !scope || ctx.screen) return null
  if (scope.mode === 'all') return scope.linked ? null : 'This project names no hive: hive_repo in its project_config.md links one.'
  if (scope.linked === 0 && scope.joined === 0) return 'You have joined no hive yet: /neuroflow:hive --init joins one.'
  if (scope.linked === 0) return `This project names no hive (hive_repo in its project_config.md links one), so your ${scope.hidden === 1 ? 'hive is' : `${scope.hidden} hives are`} hidden here.`
  return null
}

export function HiveScope({ compact = false }: { compact?: boolean }) {
  const ctx = api.context().data.value
  const [busy, setBusy] = useState(false)
  const scope = ctx?.hiveScope
  if (!ctx?.project || !scope || ctx.screen) return null
  const all = scope.mode === 'all'
  const note = compact ? null : hiveScopeText(ctx)
  const button = all || scope.hidden > 0
  if (!note && !button) return null
  const flip = async () => {
    setBusy(true)
    try {
      await postJson('/api/settings', { user: { app_hives: all ? 'project' : 'all' } })
      api.settings().invalidate()
      invalidate('/api/')
      toast(all ? 'Showing this project’s hives only' : 'Showing every hive you joined')
    } catch (e) {
      toast(`Could not switch: ${e instanceof Error ? e.message : String(e)}`, { kind: 'error' })
    } finally {
      setBusy(false)
    }
  }
  const label = all ? 'Only this project’s hives' : `Show all my hives (${scope.hidden} more)`
  return (
    <span class="ap-hivescope">
      {note && <span class="ap-quiet">{note} </span>}
      {button && (
        <button type="button" class="ap-btn is-quiet is-small" disabled={busy} onClick={() => void flip()}>
          {busy ? 'Switching…' : label}
        </button>
      )}
    </span>
  )
}
