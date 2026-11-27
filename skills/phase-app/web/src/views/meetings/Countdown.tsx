// The tab title's countdown: while a meeting starts within ten minutes, the browser tab says so
// ("8 min · Lab meeting · Board · neuroflow") on every view, so it is seen from another tab too.
// The meetings load once the first view has painted, and again every minute.

import { useEffect } from 'preact/hooks'
import { meetingsApi } from './data'
import { titleCountdown, withPrefix } from './model'

let applied: string | null = null

/** Puts the countdown in front of the title (or takes it off); returns what it applied. */
export function applyTitle(now: Date = new Date(), doc: Document = document): string | null {
  const rows = meetingsApi.all().data.value?.meetings ?? []
  const prefix = titleCountdown(rows, now)
  const next = withPrefix(doc.title, prefix, applied)
  if (next !== doc.title) doc.title = next
  applied = prefix
  return prefix
}

export function MeetingCountdown() {
  useEffect(() => {
    const q = meetingsApi.all()
    const idle = (fn: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 1500 }) : setTimeout(fn, 400))
    idle(() => void q.load())
    const reload = setInterval(() => void q.load(true), 60_000)
    const tick = setInterval(() => applyTitle(), 1000)
    return () => {
      clearInterval(reload)
      clearInterval(tick)
    }
  }, [])
  return null
}
