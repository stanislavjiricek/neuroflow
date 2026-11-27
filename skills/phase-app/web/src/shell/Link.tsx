// A link inside the app: a click navigates without a page load, Shift+click peeks, a hover or focus
// prefetches the target's data so the view paints from the cache. Ctrl and middle clicks keep the
// browser's own behaviour (a new tab).

import type { ComponentChildren } from 'preact'
import { href, navigate, prefetchRoute } from '../router'
import { keyLabel } from './keys'
import { openPeek } from './ui'

interface Props {
  to: string
  children: ComponentChildren
  class?: string
  title?: string
  'aria-current'?: 'page' | undefined
  'aria-label'?: string
  'aria-keyshortcuts'?: string
  peek?: boolean
}

export function Link({ to, children, class: cls, peek = true, ...rest }: Props) {
  const target = href(to)
  return (
    <a
      href={target}
      class={cls}
      {...rest}
      onClick={e => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.altKey) return
        e.preventDefault()
        if (e.shiftKey && peek) openPeek(target, e.currentTarget as HTMLElement)
        else navigate(target)
      }}
      onMouseDown={e => {
        // Shift+mousedown would extend the text selection and scroll the page to its start
        if (e.shiftKey && peek) e.preventDefault()
      }}
      onPointerEnter={() => prefetchRoute(target)}
      onFocus={() => prefetchRoute(target)}
    >
      {children}
    </a>
  )
}

/** A key shown beside a label, from the registry's notation: `ctrl+k` → "Ctrl K", `g h` → "G then H". */
export function Kbd({ keys }: { keys: string }) {
  return <kbd class="ap-kbd" aria-hidden="true">{keyLabel(keys)}</kbd>
}
