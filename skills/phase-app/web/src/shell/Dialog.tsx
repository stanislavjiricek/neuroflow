// A modal on the native <dialog>: the browser traps focus and makes the page behind inert; Esc
// closes (the cancel event); focus goes back to where it was when the dialog opened.

import type { ComponentChildren } from 'preact'
import { useEffect, useRef } from 'preact/hooks'

interface Props {
  open: boolean
  onClose: () => void
  label: string
  class?: string
  children: ComponentChildren
  /** a selector inside the dialog to focus when it opens */
  focus?: string
  /** 'side' slides in from the right (the task drawer) */
  placement?: 'centre' | 'top' | 'side'
}

export function Dialog({ open, onClose, label, class: cls, children, focus, placement = 'centre' }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      back.current = document.activeElement as HTMLElement | null
      dialog.showModal()
      const target = focus ? dialog.querySelector<HTMLElement>(focus) : null
      target?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
      back.current?.focus?.({ preventScroll: true })
    }
  }, [open])

  useEffect(() => () => {
    if (ref.current?.open) ref.current.close()
  }, [])

  return (
    <dialog
      ref={ref}
      class={`ap-dialog is-${placement}${cls ? ` ${cls}` : ''}`}
      aria-label={label}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === ref.current) onClose()
      }}
    >
      {open && children}
    </dialog>
  )
}
