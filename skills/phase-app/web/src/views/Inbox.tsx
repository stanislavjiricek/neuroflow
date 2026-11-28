// Inbox to zero: assignments, mentions, finished jobs and conflicts, the priority ones first. j/k
// move, E marks done, H snoozes until tomorrow morning, Enter opens. Both are saved to the flowie's
// app settings, so the inbox is the same in every window and on every machine.

import { useEffect, useRef, useState } from 'preact/hooks'
import type { InboxItem, InboxKind } from '../api/types'
import { levelName } from '../api/normalize'
import { Glyph } from '../design/Glyph'
import { todayIso, when } from '../lib/dates'
import { VirtualList } from '../lib/VirtualList'
import { href, navigate, route } from '../router'
import { register } from '../shell/keys'
import { Kbd } from '../shell/Link'
import { dialogOpen } from '../shell/ui'
import { api, boardLevels } from '../store/data'
import { appSettings, saveApp } from '../store/settings'
import { openTask } from '../store/tasks'
import { toast } from '../store/toasts'
import { inboxItems, isPriority, snoozeUntil } from './inbox-model'
import { Due, PageHead, Section } from './parts'
import { TriageBar } from './ai/parts'
import { askAttr } from './ai/ask-object'

const KIND_WORD: Record<InboxKind, string> = { assignment: 'assigned', mention: 'mention', job: 'job', conflict: 'conflict', question: 'Claude asks' }

function state() {
  return appSettings.value.inbox ?? { done: [], snoozed: {} }
}

export function markDone(item: InboxItem): void {
  const before = state()
  void saveApp({ inbox: { ...before, done: [...before.done, item.id] } })
  toast(`Done: ${item.title}`, { action: { label: 'Undo', key: 'Ctrl+Z', run: () => void saveApp({ inbox: { ...state(), done: state().done.filter(id => id !== item.id) } }) } })
}

export function snooze(item: InboxItem): void {
  const before = state()
  void saveApp({ inbox: { ...before, snoozed: { ...before.snoozed, [item.id]: snoozeUntil(new Date()) } } })
  toast(`Snoozed until tomorrow 08:00: ${item.title}`, {
    action: { label: 'Undo', key: 'Ctrl+Z', run: () => { const s = { ...state().snoozed }; delete s[item.id]; void saveApp({ inbox: { ...state(), snoozed: s } }) } },
  })
}

function openItem(item: InboxItem): void {
  if (item.kind === 'conflict') navigate(href('/health'))
  else if (item.kind === 'question') navigate(href('/ai'))
  else if (item.kind === 'assignment' && item.level && item.ref) {
    navigate(href('/board', { level: item.level }))
    openTask.value = { level: item.level, slug: item.ref }
  } else if (item.level) navigate(href('/board', { level: item.level }))
}

function Row({ item, active, onFocus }: { item: InboxItem; active: boolean; onFocus: () => void }) {
  const ctx = api.context().data.value
  return (
    <div class={`ap-irow${active ? ' is-active' : ''}`} data-item={item.id}
      data-ask={item.kind === 'assignment' && item.ref ? askAttr({ kind: 'task', id: item.ref, title: item.title, level: item.level })
        : askAttr({ kind: 'item', id: item.id, title: item.title, level: item.level })}>
      <button type="button" class="ap-irow__main" tabIndex={active ? 0 : -1} onFocus={onFocus} onClick={() => openItem(item)}>
        <span class={`ap-irow__kind is-${item.kind}`}>{KIND_WORD[item.kind]}</span>
        <span class="ap-irow__title" id={`ap-it-${item.id}`}>{item.title}</span>
        <span class="ap-irow__meta">
          {item.due && <Due date={item.due} withWord />}
          {item.from && <span>@{item.from}</span>}
          {item.level && <span>{levelName(item.level, ctx?.hives)}</span>}
          {item.at && <span>{when(item.at)}</span>}
        </span>
        {item.detail && <span class="ap-irow__detail">{item.detail}</span>}
      </button>
      <span class="ap-irow__acts">
        <button type="button" class="ap-btn is-small is-quiet" onClick={() => markDone(item)} aria-describedby={`ap-it-${item.id}`}>Done <Kbd keys="e" /></button>
        <button type="button" class="ap-btn is-small is-quiet" onClick={() => snooze(item)} aria-describedby={`ap-it-${item.id}`}>Snooze <Kbd keys="h" /></button>
      </span>
    </div>
  )
}

export function Inbox(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const project = api.project().data.value
  const items = inboxItems.value
  const today = todayIso()
  const priority = items.filter(i => isPriority(i, today))
  const rest = items.filter(i => !isPriority(i, today))
  const ordered = [...priority, ...rest]
  const [activeId, setActive] = useState<string | null>(null)
  const active = ordered.find(i => i.id === activeId) ?? ordered[0]

  useEffect(() => {
    void api.inbox().load()
    void api.settings().load()
    void api.sync().load()
    for (const level of boardLevels(ctx, project)) void api.board(level).load()
  }, [ctx?.handle])

  // The keys read the inbox as it is now (the signal and a ref), so keys pressed faster than a
  // render still act on the right item.
  const activeRef = useRef<string | null>(null)
  activeRef.current = active?.id ?? null

  useEffect(() => {
    const on = () => !dialogOpen.value && route.value.name === 'inbox'
    const now = () => {
      const t = todayIso()
      const all = inboxItems.value
      const list = [...all.filter(i => isPriority(i, t)), ...all.filter(i => !isPriority(i, t))]
      const at = Math.max(0, list.findIndex(x => x.id === activeRef.current))
      return { list, at }
    }
    const focusItem = (id: string) => {
      activeRef.current = id
      setActive(id)
      // next frame, so a row the list has only now drawn is there; skipped when a faster key already moved on, or the
      // late focus event would set the selection back
      requestAnimationFrame(() => {
        if (activeRef.current === id) document.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"] .ap-irow__main`)?.focus()
      })
    }
    const move = (step: 1 | -1) => () => {
      const { list, at } = now()
      const next = list[Math.min(list.length - 1, Math.max(0, at + step))]
      if (next) focusItem(next.id)
    }
    const act = (fn: (item: InboxItem) => void) => () => {
      const { list, at } = now()
      const item = list[at]
      if (!item) return false
      const after = list[at + 1] ?? list[at - 1]
      fn(item)
      if (after) focusItem(after.id)
      return true
    }
    return register([
      { id: 'inbox.j', keys: 'j', label: 'Next item', group: 'Inbox', when: on, run: move(1) },
      { id: 'inbox.k', keys: 'k', label: 'Previous item', group: 'Inbox', when: on, run: move(-1) },
      { id: 'inbox.e', keys: 'e', label: 'Done', group: 'Inbox', when: on, run: act(markDone) },
      { id: 'inbox.h', keys: 'h', label: 'Snooze until tomorrow 08:00', group: 'Inbox', when: on, run: act(snooze) },
    ])
  }, [])

  if (ctx?.screen) {
    return <div class="ap-view"><PageHead title="Inbox" /><p class="ap-empty">The inbox is private: it stays hidden on a shared screen.</p></div>
  }

  const list = (rows: InboxItem[], label: string) => (
    <VirtualList items={rows} rowHeight={84} height={560} keyOf={i => i.id} label={label} class="ap-ilist"
      render={item => <Row item={item} active={item.id === active?.id} onFocus={() => setActive(item.id)} />} />
  )

  return (
    <div class="ap-view ap-inbox">
      <PageHead title="Inbox" sub={items.length ? `${items.length} waiting · ${priority.length} priority` : undefined} />
      {items.length === 0 ? (
        <div class="ap-zero">
          <Glyph name="visited" />
          <p class="ap-zero__title">Inbox zero</p>
          <p class="ap-quiet">Nothing waits for you. New assignments, mentions, finished jobs and conflicts arrive here.</p>
        </div>
      ) : (
        <>
          <TriageBar items={ordered} onDone={markDone} onSnooze={snooze} onOpen={openItem} />
          <Section label="Priority" aside={<span class="ap-num">{priority.length}</span>}>
            {priority.length ? list(priority, 'Priority') : <p class="ap-quiet">Nothing urgent.</p>}
          </Section>
          <Section label="Everything else" aside={<span class="ap-num">{rest.length}</span>}>
            {rest.length ? list(rest, 'Everything else') : <p class="ap-quiet">Nothing else.</p>}
          </Section>
          <p class="ap-legend"><Kbd keys="j" /><Kbd keys="k" /> move · <Kbd keys="e" /> done · <Kbd keys="h" /> snooze · <Kbd keys="enter" /> open</p>
        </>
      )}
    </div>
  )
}
