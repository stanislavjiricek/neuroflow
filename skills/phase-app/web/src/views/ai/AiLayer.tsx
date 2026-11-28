// What the AI area adds to every view: the Ask bubble (A), the ask panel, the assign dialog, the
// board's Shift+A, which gives the focused project card to Claude, and Claude on any object: `a` on a
// focused object (`data-ask`) or its "Claude" button opens the panel about that object. Hidden on a
// shared screen.

import { useEffect } from 'preact/hooks'
import './ai.css'
import { route } from '../../router'
import { register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { api } from '../../store/data'
import { openTask } from '../../store/tasks'
import { askContext } from './ai-model'
import { AskHere } from './AskHere'
import { AskPanel } from './AskPanel'
import { readAsk, type AskObject } from './ask-object'
import { AssignDialog } from './AssignDialog'
import { askOpen, assignOpen } from './ai-store'

/** Opens the ask panel about what is on the screen now, or about one object on it. */
export function openAsk(draft?: string, object?: AskObject): void {
  const task = openTask.value
  const card = task ? api.board(task.level).data.value?.cards.find(c => c.slug === task.slug) : undefined
  askOpen.value = {
    thread: null, context: askContext(route.value, task ? { ...task, title: card?.title } : null),
    ...(object ? { object } : {}), ...(draft ? { draft } : {}),
  }
}

/** The object the keyboard focus is in, if any: `a` asks about it, not the whole view. */
export function focusedObject(): AskObject | undefined {
  return readAsk(document.activeElement)?.obj
}

function focusedProjectCard(): string | null {
  if (route.value.name !== 'board' || (route.value.query.get('level') ?? 'project') !== 'project') return null
  const slug = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-card]')?.dataset['card']
  return slug && !slug.startsWith('new-') ? slug : null
}

export function AiLayer() {
  const ctx = api.context().data.value
  const hidden = !ctx || ctx.screen
  useEffect(() => {
    const free = () => !dialogOpen.value && !api.context().data.value?.screen
    return register([
      { id: 'ai.ask', keys: 'a', label: 'Ask Claude about the focused object, or this view', group: 'Everywhere', when: free, run: () => openAsk(undefined, focusedObject()) },
      {
        id: 'ai.assign', keys: 'shift+a', label: 'Give the focused card to Claude', group: 'Board',
        when: () => free() && focusedProjectCard() !== null,
        run: () => { assignOpen.value = { slug: focusedProjectCard()! } },
      },
    ])
  }, [])
  useEffect(() => {
    document.documentElement.classList.toggle('ap-has-askbubble', !hidden)
    return () => document.documentElement.classList.remove('ap-has-askbubble')
  }, [hidden])
  if (hidden) return null
  return (
    <>
      <button type="button" class="ap-askbubble" onClick={() => openAsk()} aria-keyshortcuts="A" title="Ask Claude about this view (A)">
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
          <path d="M3 3.5h10v6.5H7.5L4.5 12.6V10H3Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
        </svg>
        <span>Ask Claude</span>
        <Kbd keys="a" />
      </button>
      <AskHere onAsk={object => openAsk(undefined, object)} />
      <AskPanel />
      <AssignDialog />
    </>
  )
}
