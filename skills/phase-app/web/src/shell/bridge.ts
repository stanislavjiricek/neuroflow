// The bridge to the live Claude Code session: the app asks, the mod shows the request, the person
// starts it there. Nothing runs from the app without that step.

import { describeError, postJson } from '../api/client'
import type { BridgeResult } from '../api/types'
import { toast } from '../store/toasts'

export async function sendToClaude(command: string): Promise<boolean> {
  try {
    await postJson<BridgeResult>('/api/bridge', { command })
    toast(`Sent ${command} to Claude Code: start it there`)
    return true
  } catch (error) {
    toast(`Could not send ${command}: ${describeError(error)}`, { kind: 'error', action: { label: 'Retry', run: () => void sendToClaude(command) } })
    return false
  }
}
