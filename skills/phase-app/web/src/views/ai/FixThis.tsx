// "Fix this": one click hands a finding, a needs-attention line or a sync conflict to the live Claude
// Code session through the bridge. The person starts it there; nothing runs from the app on its own.

import { useState } from 'preact/hooks'
import { api } from '../../store/data'
import { fixThis } from './ai-store'

export function FixThis({ kind, text, files, level }: { kind: 'attention' | 'conflict' | 'finding' | 'sync' | 'glia'; text: string; files?: string[]; level?: string }) {
  const [sent, setSent] = useState(false)
  if (api.context().data.value?.screen) return null
  return (
    <button
      type="button"
      class="ap-btn is-small is-quiet ap-fix"
      disabled={sent}
      aria-label={`Fix this in Claude Code: ${text}`}
      onClick={() => void fixThis({ kind, text, ...(files?.length ? { files } : {}), ...(level ? { level } : {}) }).then(ok => setSent(ok))}
    >
      {sent ? 'Sent to Claude Code' : 'Fix this'}
    </button>
  )
}
