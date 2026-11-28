// What the shell has open: the palette, quick capture, the shortcuts overlay and Peek.

import { computed, signal } from '@preact/signals'
import { openTask, pushQueue } from '../store/tasks'
import { askOpen, assignOpen } from '../views/ai/ai-store'

export const paletteOpen = signal(false)
export const captureOpen = signal(false)
export const shortcutsOpen = signal(false)

/** Peek: a view shown over the current one; Esc returns focus and scroll to where they were. */
export interface PeekState {
  to: string
  returnFocus: HTMLElement | null
  scroll: number
}
export const peek = signal<PeekState | null>(null)

export function openPeek(to: string, from?: HTMLElement | null): void {
  // the opener takes the focus first, so the dialog gives it back there when Peek closes
  from?.focus({ preventScroll: true })
  peek.value = { to, returnFocus: from ?? (document.activeElement as HTMLElement | null), scroll: window.scrollY }
}

export function closePeek(): void {
  const state = peek.value
  peek.value = null
  if (!state) return
  requestAnimationFrame(() => {
    window.scrollTo(0, state.scroll)
    state.returnFocus?.focus({ preventScroll: true })
  })
}

/** True while any dialog holds the keys: view keys stay quiet then. */
export const dialogOpen = computed(() =>
  paletteOpen.value || captureOpen.value || shortcutsOpen.value || peek.value !== null
  || openTask.value !== null || pushQueue.value.length > 0
  || askOpen.value !== null || assignOpen.value !== null)
