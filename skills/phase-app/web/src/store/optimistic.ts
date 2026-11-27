// Optimistic writes: the screen changes in the same frame as the key press or the drop, the request
// follows, and a refusal puts the screen back and says why, with Retry.

import { describeError } from '../api/client'
import { toast } from './toasts'

export interface Optimistic<T> {
  /** changes the screen now; returns what puts it back */
  apply: () => () => void
  request: () => Promise<T>
  done?: (result: T) => void
  /** the first words of the error toast: "Could not move …" */
  failure: string
}

export async function optimistic<T>(op: Optimistic<T>): Promise<T | null> {
  const rollback = op.apply()
  try {
    const result = await op.request()
    op.done?.(result)
    return result
  } catch (error) {
    rollback()
    toast(`${op.failure}: ${describeError(error)}`, {
      kind: 'error',
      action: { label: 'Retry', run: () => void optimistic(op) },
    })
    return null
  }
}
