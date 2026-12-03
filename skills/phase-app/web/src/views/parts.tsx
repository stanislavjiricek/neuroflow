// Pieces every view uses: a section with its label, a level with its emoji, a due date with its legend glyph, and
// the states of a query (the spiking ring only while nothing is cached yet, an error that says what to do).

import type { ComponentChildren } from 'preact'
import { useEffect } from 'preact/hooks'
import { levelParts } from '../api/normalize'
import { Glyph } from '../design/Glyph'
import { Spiking } from '../design/rings'
import { relativeDay, todayIso, urgency, urgencyGlyph } from '../lib/dates'
import { api } from '../store/data'
import type { Query } from '../store/query'

export function Section({ label, children, id, aside, class: cls }: { label: string; children: ComponentChildren; id?: string; aside?: ComponentChildren; class?: string }) {
  const hid = id ?? `s-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return (
    <section class={`ap-section${cls ? ` ${cls}` : ''}`} aria-labelledby={hid}>
      <div class="ap-section__head">
        <h2 class="ap-label" id={hid}>{label}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

/** A level (project, flowie, a hive, another repository) as every tab row and level label shows it: its emoji — the
 *  hive's own, or the default of its kind — hidden from screen readers, then its name, which stays the label. `name`
 *  overrides the name the window's context gives it (a summary from the server names its hive itself). */
export function LevelLabel({ level, name }: { level: string; name?: string }) {
  const parts = levelParts(level, api.context().data.value?.hives, name)
  return <span class="ap-level"><span class="ap-level__emoji" aria-hidden="true">{parts.emoji}</span>{parts.name}</span>
}

const URGENCY_WORD = { overdue: 'overdue', soon: 'due soon', near: 'due within two weeks', far: '' } as const

export function Due({ date, today = todayIso(), withWord = false }: { date: string; today?: string; withWord?: boolean }) {
  const u = urgency(date, today)
  return (
    <span class={`ap-due is-${u}`} title={date}>
      <Glyph name={urgencyGlyph(u)} />
      <span>{relativeDay(date, today)}</span>
      {withWord && URGENCY_WORD[u] && <span class="ap-sr">, {URGENCY_WORD[u]}</span>}
    </span>
  )
}

export function Loading<T>({ q, children, what }: { q: Query<T>; children: (data: T) => ComponentChildren; what: string }) {
  useEffect(() => {
    void q.load()
  }, [q.url])
  const data = q.data.value
  if (data !== undefined) return <>{children(data)}</>
  if (q.error.value) {
    return (
      <div class="ap-empty" role="alert">
        <p>Could not load {what}: {q.error.value}</p>
        <button type="button" class="ap-btn" onClick={() => void q.load(true)}>Try again</button>
      </div>
    )
  }
  return <div class="ap-loading"><Spiking label={`Loading ${what}`} /> <span>Loading {what}</span></div>
}

export function PageHead({ title, sub, children }: { title: string; sub?: ComponentChildren; children?: ComponentChildren }) {
  return (
    <div class="ap-pagehead">
      <div>
        <h1 class="ap-h1">{title}</h1>
        {sub && <p class="ap-pagehead__sub">{sub}</p>}
      </div>
      {children && <div class="ap-pagehead__tools">{children}</div>}
    </div>
  )
}
