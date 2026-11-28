// Quick capture (c, anywhere): one line becomes a task on the right board. The parse shows under the
// field as you type, so what Enter will save is never a surprise.

import { useState } from 'preact/hooks'
import { parseCapture, describeCapture } from '../lib/capture'
import { todayIso } from '../lib/dates'
import { levelName } from '../api/normalize'
import { api } from '../store/data'
import { appSettings } from '../store/settings'
import { addTask } from '../store/tasks'
import { DEFAULT_FORM } from '../views/ai/ai-model'
import { assign } from '../views/ai/ai-store'
import { Dialog } from './Dialog'
import { Kbd } from './Link'
import { captureOpen } from './ui'

/** `^hive` alone means the first hive; `^hive:key` that one. */
export function captureLevel(level: string | null, fallback: string, hives: { key: string }[]): string {
  if (!level) return fallback
  if (level === 'hive') return hives[0] ? `hive:${hives[0].key}` : fallback
  return level
}

export function QuickCapture() {
  const close = () => (captureOpen.value = false)
  return (
    <Dialog open={captureOpen.value} onClose={close} label="Capture a task" placement="top" class="ap-capture" focus="input">
      <CaptureBody close={close} />
    </Dialog>
  )
}

function CaptureBody({ close }: { close: () => void }) {
  const [text, setText] = useState('')
  const ctx = api.context().data.value
  const today = todayIso()
  const locales = typeof navigator !== 'undefined' ? navigator.languages : []
  const parsed = parseCapture(text, { today, locales, aliases: appSettings.value.aliases })
  const fallback = ctx?.project ? 'project' : ctx?.flowie ? 'flowie' : 'project'
  const level = captureLevel(parsed.level, fallback, ctx?.hives ?? [])
  const parts = describeCapture(parsed, today, locales[0] ?? 'en')

  const save = () => {
    if (!parsed.title.trim()) return
    close()
    if (parsed.owner === 'agent' && level === 'project') {
      // `@agent`: Claude takes the new task (commands/tasks.md → The agent as an assignee)
      void assign({ title: parsed.title, due: parsed.due, tags: parsed.tags, ...(parsed.time ? { notes: `at ${parsed.time}` } : {}) }, DEFAULT_FORM)
      return
    }
    void addTask(level, {
      title: parsed.title, due: parsed.due, tags: parsed.tags, owner: parsed.owner,
      ...(parsed.time ? { notes: `at ${parsed.time}` } : {}),
    })
  }

  return (
    <form class="ap-capture__body" onSubmit={e => { e.preventDefault(); save() }}>
      <label class="ap-label" for="ap-capture-input">New task on {levelName(level, ctx?.hives)}</label>
      <input
        id="ap-capture-input"
        type="text"
        autocomplete="off"
        spellcheck={false}
        placeholder="tomorrow 14:00 check ICA #eeg @jana"
        value={text}
        onInput={e => setText((e.currentTarget as HTMLInputElement).value)}
        aria-describedby="ap-capture-parse"
      />
      <div id="ap-capture-parse" class="ap-capture__parse" aria-live="polite">
        {parsed.title ? <span class="ap-capture__title">{parsed.title}</span> : <span class="ap-quiet">Type a title; a date, #tags, @owner and ^flowie or ^hive are read from the line.</span>}
        {parts.map(p => <span key={p} class="ap-chip">{p}</span>)}
      </div>
      <div class="ap-capture__foot">
        <button type="button" class="ap-btn is-quiet" onClick={close}>Cancel <Kbd keys="escape" /></button>
        <button type="submit" class="ap-btn" disabled={!parsed.title.trim()}>Add task <Kbd keys="enter" /></button>
      </div>
    </form>
  )
}
