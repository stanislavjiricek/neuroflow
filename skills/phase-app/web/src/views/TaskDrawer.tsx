// The task drawer: a task's fields, its meeting keys (meeting_item, meeting_note), its notes and its
// git history, beside the board. Each field saves on its own (Enter or leaving the field) with Undo.

import type { Card } from '../api/types'
import { columnsOf } from '../api/normalize'
import { Glyph } from '../design/Glyph'
import { PHASE_IDS } from '../design/phases'
import { when } from '../lib/dates'
import { Dialog } from '../shell/Dialog'
import { Kbd } from '../shell/Link'
import { api } from '../store/data'
import { editTask, moveCard, openTask, takeTask, type EditableField } from '../store/tasks'
import { runLatestAction } from '../store/toasts'
import { AgentPanel } from './ai/parts'
import { LevelLabel } from './parts'

function TextField({ label, value, field, onSave, type = 'text', placeholder }: {
  label: string; value: string; field: EditableField; onSave: (field: EditableField, value: string) => void; type?: string; placeholder?: string
}) {
  return (
    <label class="ap-field">
      <span class="ap-label">{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={e => {
          const next = (e.currentTarget as HTMLInputElement).value
          if (next !== value) onSave(field, next)
        }}
        onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur() }}
      />
    </label>
  )
}

function DrawerBody({ level, card }: { level: string; card: Card }) {
  const ctx = api.context().data.value
  const board = api.board(level).data.value
  const detail = api.task(level, card.slug)
  if (detail.data.value === undefined && !detail.loading.value && !detail.error.value) void detail.load()
  const columns = board ? columnsOf(board) : []
  const save = (field: EditableField, value: string) => {
    let v: unknown = value.trim() || null
    if (field === 'tags') v = value.split(/[,\s]+/).map(t => t.replace(/^#/, '')).filter(Boolean)
    if (field === 'owner' && typeof v === 'string') v = v.replace(/^@/, '')
    void editTask(level, card.slug, { [field]: v } as Partial<Card>)
  }
  const hiveKey = level.startsWith('hive:') ? level.slice(5) : null
  const history = detail.data.value?.history ?? []
  return (
    <div class="ap-drawer">
      <div class="ap-drawer__bar">
        <span class="ap-label"><LevelLabel level={level} /> · <span class="ap-mono">{card.slug}</span></span>
        <button type="button" class="ap-btn is-quiet" onClick={() => (openTask.value = null)}>Close <Kbd keys="escape" /></button>
      </div>
      <label class="ap-field ap-drawer__title">
        <span class="ap-sr">Title</span>
        <input type="text" value={card.title}
          onChange={e => { const v = (e.currentTarget as HTMLInputElement).value.trim(); if (v && v !== card.title) save('title', v) }}
          onKeyDown={e => { if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur() }} />
      </label>
      {card.pointer && (
        <p class="ap-drawer__pointer"><Glyph name="team" /> A team task in {card.pointer.hive}. Its column on the hive board always wins; moving it here moves the hive task.</p>
      )}
      <div class="ap-drawer__grid">
        <label class="ap-field">
          <span class="ap-label">Column</span>
          <select value={card.column} onChange={e => void moveCard(level, card.slug, (e.currentTarget as HTMLSelectElement).value)}>
            {columns.map(c => <option key={c.id} value={c.id}>{c.label ?? c.id}</option>)}
          </select>
        </label>
        <TextField label="Owner" field="owner" value={card.owner ?? ''} placeholder="handle" onSave={save} />
        <TextField label="Due" field="due" type="date" value={card.due ?? ''} onSave={save} />
        <TextField label="Tags" field="tags" value={(card.tags ?? []).join(', ')} placeholder="eeg, ica" onSave={save} />
        <label class="ap-field">
          <span class="ap-label">Phase</span>
          <select value={card.phase ?? ''} onChange={e => save('phase', (e.currentTarget as HTMLSelectElement).value)}>
            <option value="">none</option>
            {PHASE_IDS.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <label class="ap-field">
          <span class="ap-label">Meeting item</span>
          <select value={card.meeting_item ?? ''} onChange={e => save('meeting_item', (e.currentTarget as HTMLSelectElement).value)}>
            <option value="">update (default)</option>
            <option value="update">update</option>
            <option value="tension">tension</option>
          </select>
        </label>
      </div>
      <TextField label="Meeting note (one line for the next meeting)" field="meeting_note" value={card.meeting_note ?? ''} onSave={save} />
      <AgentPanel level={level} card={card} />
      <h3 class="ap-label">Notes</h3>
      {detail.data.value?.notes
        ? <div class="ap-drawer__notes">{detail.data.value.notes.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>
        : <p class="ap-quiet">No notes in the task file.</p>}
      <h3 class="ap-label">History</h3>
      {history.length
        ? <ul class="ap-history">{history.map(h => <li key={h.sha}><span class="ap-mono">{h.sha.slice(0, 7)}</span> {h.subject} <span class="ap-quiet">{when(h.at)}{h.author ? ` · @${h.author}` : ''}</span></li>)}</ul>
        : <p class="ap-quiet">The task's git history shows here once the server reads it.</p>}
      <div class="ap-drawer__foot">
        <button type="button" class="ap-btn is-quiet" onClick={() => runLatestAction('Undo')}>Undo the last change <Kbd keys="ctrl+z" /></button>
        {hiveKey && card.owner !== ctx?.handle && (
          <button type="button" class="ap-btn is-quiet" onClick={() => void takeTask(hiveKey, card.slug)}>Take it onto my flowie board</button>
        )}
      </div>
    </div>
  )
}

export function TaskDrawer() {
  const open = openTask.value
  const card = open ? api.board(open.level).data.value?.cards.find(c => c.slug === open.slug) : undefined
  return (
    <Dialog open={!!open && !!card} onClose={() => (openTask.value = null)} label={card ? `Task: ${card.title}` : 'Task'} placement="side" class="ap-drawerdlg" focus=".ap-drawer__title input">
      {open && card && <DrawerBody level={open.level} card={card} />}
    </Dialog>
  )
}
