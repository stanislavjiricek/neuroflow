// The app's one key registry. Every shortcut is registered here with a label and a group, so the `?`
// overlay, the palette, menus and tooltips all show the same key. A letter means one thing per
// view, as in the mod (h/j/k/l move, x cancel, r reread, q close).
//
// Keys are written as `ctrl+k`, `shift+h`, `?`, or a sequence `g h` (g, then h within a second).
// Plain keys never fire while a text field has the focus; chords with Ctrl or Meta do.

import { signal } from '@preact/signals'

export interface Binding {
  id: string
  keys: string
  label: string
  group: 'Everywhere' | 'Go to' | 'Board' | 'Notifications' | 'Project' | 'Dialogs' | 'Lab' | 'Knowledge' | 'Meetings' | 'Live'
  run: (event: KeyboardEvent) => void | boolean
  /** active only while this returns true (the view is open, no dialog is) */
  when?: () => boolean
  /** shown in the `?` overlay (default true) */
  listed?: boolean
}

export const bindings = signal<Binding[]>([])

export function register(list: Binding[]): () => void {
  bindings.value = [...bindings.value.filter(b => !list.some(n => n.id === b.id)), ...list]
  const ids = new Set(list.map(b => b.id))
  return () => {
    bindings.value = bindings.value.filter(b => !ids.has(b.id))
  }
}

/** `ctrl+k` → "Ctrl K"; on a Mac Ctrl reads ⌘ only where the binding uses mod. */
export function keyLabel(keys: string): string {
  return keys
    .split(' ')
    .map(step => step.split('+').map(part => {
      if (part === 'ctrl') return 'Ctrl'
      if (part === 'shift') return 'Shift'
      if (part === 'alt') return 'Alt'
      if (part === 'enter') return 'Enter'
      if (part === 'escape') return 'Esc'
      if (part === 'space') return 'Space'
      if (part.length === 1) return part.toUpperCase() === part.toLowerCase() ? part : part.toUpperCase()
      return part[0]!.toUpperCase() + part.slice(1)
    }).join(' '))
    .join(' then ')
}

/** The key an event stands for, in the registry's notation. */
export function eventKey(event: KeyboardEvent): string {
  const key = event.key === ' ' ? 'space' : event.key.length === 1 ? event.key.toLowerCase() : event.key.toLowerCase()
  const parts: string[] = []
  if (event.ctrlKey || event.metaKey) parts.push('ctrl')
  if (event.altKey) parts.push('alt')
  // Shift is part of the character for symbols (? is shift+/): only letters and named keys carry it
  if (event.shiftKey && (/^[a-z]$/.test(key) || key.length > 1)) parts.push('shift')
  parts.push(key)
  return parts.join('+')
}

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || !el.tagName) return false
  if (el.isContentEditable) return true
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type
    return !['checkbox', 'radio', 'button', 'submit', 'range'].includes(type)
  }
  return false
}

let pending: { key: string; at: number } | null = null
const SEQUENCE_MS = 1000
/** A key that matched nothing waits this long for a view that is still mounting (g b, then 3 at once). */
const HOLD_MS = 500
let held: { init: KeyboardEventInit; at: number }[] = []

/** Called when the bindings change: a key typed a moment ago, before the view that answers it had registered, runs
 *  now. Held keys never had a default prevented and never ran anything, so running them late changes nothing else. */
export function replayHeld(now = Date.now()): void {
  const keys = held.filter(h => now - h.at < HOLD_MS)
  held = []
  for (const h of keys) dispatch(new KeyboardEvent('keydown', h.init), bindings.value, now, false)
}

/** Finds and runs the binding for a key event; true when one ran. */
export function dispatch(event: KeyboardEvent, list: Binding[] = bindings.value, now = Date.now(), hold = true): boolean {
  const key = eventKey(event)
  const typing = isTyping(event.target)
  const chord = key.startsWith('ctrl+') || key.startsWith('alt+')
  if (typing && !chord && key !== 'escape') {
    pending = null
    return false
  }
  const candidates: string[] = []
  if (pending && now - pending.at < SEQUENCE_MS) candidates.push(`${pending.key} ${key}`)
  candidates.push(key)
  for (const combo of candidates) {
    const binding = list.find(b => b.keys === combo && (b.when ? b.when() : true))
    if (binding) {
      pending = null
      const handled = binding.run(event)
      if (handled !== false) {
        event.preventDefault()
        return true
      }
    }
  }
  // the first key of a sequence waits for its second
  if (list.some(b => b.keys.startsWith(`${key} `) && (b.when ? b.when() : true))) {
    pending = { key, at: now }
    event.preventDefault()
    return true
  }
  if (hold && !typing && !chord && pending === null) {
    held.push({ init: { key: event.key, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey }, at: now })
  }
  pending = null
  return false
}

export function startKeys(): void {
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return
    dispatch(event)
  })
  let seen = bindings.value
  bindings.subscribe(list => {
    if (list !== seen && held.length) queueMicrotask(() => replayHeld())
    seen = list
  })
}
