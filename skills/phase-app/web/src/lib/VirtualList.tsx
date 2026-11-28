// A virtualized list for long lists (inbox, board columns, news): rows of one height inside a box
// that scrolls by itself, only the rows in view (plus a margin) in the DOM. Short lists render whole,
// so find-in-page and screen readers see everything when it costs nothing.

import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'

export const VIRTUAL_FROM = 60

export function visibleRange(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 6): [number, number] {
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
  const last = Math.min(count, Math.ceil((scrollTop + viewport) / rowHeight) + overscan)
  return [first, Math.max(first, last)]
}

interface Props<T> {
  items: T[]
  rowHeight: number
  /** the box's height when the list is virtual */
  height: number
  render: (item: T, index: number) => ComponentChildren
  keyOf: (item: T) => string
  class?: string
  label?: string
  role?: 'list'
}

export function VirtualList<T>({ items, rowHeight, height, render, keyOf, class: cls, label, role = 'list' }: Props<T>) {
  const box = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  const virtual = items.length >= VIRTUAL_FROM
  useLayoutEffect(() => {
    if (!virtual) return
    const el = box.current
    if (!el) return
    const onScroll = () => setTop(el.scrollTop)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [virtual])

  if (!virtual) {
    return (
      <div class={cls} role={role} aria-label={label}>
        {items.map((item, i) => <div key={keyOf(item)} role="listitem">{render(item, i)}</div>)}
      </div>
    )
  }
  const [first, last] = visibleRange(top, height, rowHeight, items.length)
  return (
    <div ref={box} class={`${cls ?? ''} ap-virtual`} style={{ height: `${height}px`, overflowY: 'auto' }} role={role} aria-label={label} data-virtual="true" tabIndex={0}>
      <div style={{ height: `${items.length * rowHeight}px`, position: 'relative' }}>
        {items.slice(first, last).map((item, i) => (
          <div key={keyOf(item)} role="listitem" aria-setsize={items.length} aria-posinset={first + i + 1}
            style={{ position: 'absolute', top: `${(first + i) * rowHeight}px`, left: 0, right: 0, height: `${rowHeight}px` }}>
            {render(item, first + i)}
          </div>
        ))}
      </div>
    </div>
  )
}
