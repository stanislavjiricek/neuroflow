// The one "Claude" button of Claude on any object: it appears at the object (`data-ask`) the pointer rests
// on or the keyboard focus is in, and opens the ask panel about that object. The keyboard's way is `a` on
// the focused object (AiLayer); the button says so. One button for the whole app, positioned over the
// object's top-right corner, never one per row. Hidden on a shared screen with the rest of the AI layer.

import { signal } from '@preact/signals'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { route } from '../../router'
import { Kbd } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { chipText, readAsk, type AskObject } from './ask-object'

export interface AskTarget {
  el: Element
  obj: AskObject
  via: 'pointer' | 'focus'
}

export const askTarget = signal<AskTarget | null>(null)

/** How long the pointer rests on an object before the button shows, and how long it stays after it left. */
const SHOW_MS = 150
const HIDE_MS = 250

/** Where the button sits: straddling the object's top edge at its right end, inside the window; null off screen. */
export function placeAt(rect: { top: number; right: number; bottom: number }, size: { w: number; h: number }, view: { w: number; h: number }): { top: number; left: number } | null {
  if (rect.bottom < 0 || rect.top > view.h) return null
  const top = Math.max(4, Math.min(view.h - size.h - 4, rect.top - size.h / 2))
  const left = Math.max(4, Math.min(view.w - size.w - 4, rect.right - size.w - 8))
  return { top: Math.round(top), left: Math.round(left) }
}

/** The element to give the focus to before the panel opens, so closing it comes back to the object. */
function focusable(el: Element): HTMLElement | null {
  if (el instanceof HTMLElement && el.tabIndex >= 0) return el
  return el.querySelector<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"]), input, select, textarea')
}

export function AskHere({ onAsk }: { onAsk: (obj: AskObject) => void }) {
  const button = useRef<HTMLButtonElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)
  const target = askTarget.value
  const blocked = dialogOpen.value

  useEffect(() => {
    let showTimer: number | undefined
    let hideTimer: number | undefined
    const clear = () => { window.clearTimeout(showTimer); window.clearTimeout(hideTimer) }
    const hideSoon = (via: AskTarget['via']) => {
      window.clearTimeout(hideTimer)
      hideTimer = window.setTimeout(() => { if (askTarget.value?.via === via) askTarget.value = null }, HIDE_MS)
    }
    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      const el = e.target as Element | null
      if (button.current && el && button.current.contains(el)) { clear(); return }
      const found = readAsk(el)
      window.clearTimeout(showTimer)
      if (!found) {
        if (askTarget.value?.via === 'pointer') hideSoon('pointer')
        return
      }
      window.clearTimeout(hideTimer)
      if (askTarget.value?.el === found.el) return
      showTimer = window.setTimeout(() => { askTarget.value = { ...found, via: 'pointer' } }, SHOW_MS)
    }
    const onOut = (e: PointerEvent) => {
      // the pointer left the window
      if (!e.relatedTarget && askTarget.value?.via === 'pointer') hideSoon('pointer')
    }
    const onFocus = (e: FocusEvent) => {
      const el = e.target as Element | null
      if (button.current && el && button.current.contains(el)) { clear(); return }
      const found = readAsk(el)
      // a click focuses too: the pointer already shows the button; the keyboard's focus shows it at once
      if (found && el instanceof HTMLElement && el.matches(':focus-visible')) {
        clear()
        askTarget.value = { ...found, via: 'focus' }
      } else if (askTarget.value?.via === 'focus') {
        askTarget.value = null
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && askTarget.value?.via === 'pointer') askTarget.value = null
    }
    document.addEventListener('pointerover', onOver)
    document.addEventListener('pointerout', onOut)
    document.addEventListener('focusin', onFocus)
    document.addEventListener('keydown', onKey)
    const off = route.subscribe(() => { askTarget.value = null })
    return () => {
      clear()
      off()
      document.removeEventListener('pointerover', onOver)
      document.removeEventListener('pointerout', onOut)
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('keydown', onKey)
      askTarget.value = null
    }
  }, [])

  useLayoutEffect(() => {
    if (!target) { setPos(null); return }
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!target.el.isConnected) { askTarget.value = null; return }
        const b = button.current
        setPos(placeAt(target.el.getBoundingClientRect(), { w: b?.offsetWidth || 80, h: b?.offsetHeight || 24 },
          { w: document.documentElement.clientWidth, h: window.innerHeight }))
      })
    }
    update()
    window.addEventListener('scroll', update, { capture: true, passive: true })
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', update, { capture: true })
      window.removeEventListener('resize', update)
    }
  }, [target])

  if (!target || blocked) return null
  return (
    <>
      <button
        ref={button}
        type="button"
        class={`ap-askhere${pos ? ' is-placed' : ''}`}
        style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : undefined}
        aria-keyshortcuts="A"
        aria-describedby="ap-askhere-about"
        title="Ask Claude about this, or give Claude a task about it (A)"
        onClick={() => {
          const t = askTarget.value
          if (!t) return
          focusable(t.el)?.focus({ preventScroll: true })
          askTarget.value = null
          onAsk(t.obj)
        }}
        onBlur={e => {
          const next = e.relatedTarget as Element | null
          if (!next || !target.el.contains(next)) askTarget.value = null
        }}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
          <path d="M3 3.5h10v6.5H7.5L4.5 12.6V10H3Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
        </svg>
        <span>Claude</span>
        <span class="ap-sr">: ask or give a task</span>
        <Kbd keys="a" />
      </button>
      <span id="ap-askhere-about" class="ap-sr">{chipText(target.obj)}</span>
    </>
  )
}
