// Toasts: one line that says what changed, with Undo or Retry beside it. A toast never asks a
// question that matters (the push dialog does); it only offers to take a step back or try again.

import { signal } from '@preact/signals'

export interface ToastAction {
  label: string
  /** the key that runs it while the toast is up, shown beside the label */
  key?: string
  run: () => void
}

export interface Toast {
  id: number
  text: string
  kind: 'info' | 'error'
  action?: ToastAction
}

export const toasts = signal<Toast[]>([])
let next = 1
const timers = new Map<number, ReturnType<typeof setTimeout>>()

export function dismiss(id: number): void {
  toasts.value = toasts.value.filter(t => t.id !== id)
  clearTimeout(timers.get(id))
  timers.delete(id)
}

export function toast(text: string, options: { kind?: Toast['kind']; action?: ToastAction; ms?: number } = {}): number {
  const id = next++
  toasts.value = [...toasts.value.slice(-2), { id, text, kind: options.kind ?? 'info', action: options.action }]
  const ms = options.ms ?? (options.kind === 'error' ? 10000 : 6000)
  timers.set(id, setTimeout(() => dismiss(id), ms))
  return id
}

/** The newest toast's action, for its key (Ctrl+Z for Undo). */
export function runLatestAction(label?: string): boolean {
  const latest = [...toasts.value].reverse().find(t => t.action && (!label || t.action.label === label))
  if (!latest?.action) return false
  dismiss(latest.id)
  latest.action.run()
  return true
}
