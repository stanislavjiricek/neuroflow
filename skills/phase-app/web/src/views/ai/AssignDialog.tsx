// Give a task to Claude: how it runs (in the background, or in the live Claude Code session), what it
// may do (edit files, one Bash pattern), its limits per run (glia's limit model) and which data it may
// read (the project's ai_processing decides on the server). tasks.py checks the block again.

import { useState } from 'preact/hooks'
import { api } from '../../store/data'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { DEFAULT_FORM, type AssignForm } from './ai-model'
import { assign, assignOpen } from './ai-store'

function AssignBody() {
  const target = assignOpen.value!
  const [form, setForm] = useState<AssignForm>(target.form ?? { ...DEFAULT_FORM })
  const [notes, setNotes] = useState(target.notes ?? '')
  const [busy, setBusy] = useState(false)
  const card = target.slug ? api.board('project').data.value?.cards.find(c => c.slug === target.slug) : undefined
  const set = <K extends keyof AssignForm>(key: K, value: AssignForm[K]) => setForm({ ...form, [key]: value })
  const num = (key: 'turns' | 'minutes' | 'usd') => (e: Event) => set(key, Math.max(0, Number((e.currentTarget as HTMLInputElement).value) || 0))
  const submit = async () => {
    setBusy(true)
    const result = await assign({ ...(target.slug ? { slug: target.slug } : { title: target.title }), notes: notes.trim() || undefined }, form)
    setBusy(false)
    if (result) assignOpen.value = null
  }
  return (
    <form class="ap-assign" onSubmit={e => { e.preventDefault(); void submit() }}>
      <h2 class="ap-assign__title">Give “{card?.title ?? target.title ?? target.slug}” to Claude</h2>
      <fieldset class="ap-assign__modes">
        <legend class="ap-label">How it runs</legend>
        <label class="ap-check"><input type="radio" name="ap-mode" checked={form.mode === 'background'} onChange={() => set('mode', 'background')} /> In the background (the app runs it, one task at a time)</label>
        <label class="ap-check"><input type="radio" name="ap-mode" checked={form.mode === 'session'} onChange={() => set('mode', 'session')} /> In my Claude Code session (I start it there)</label>
      </fieldset>
      <div class="ap-drawer__grid">
        <label class="ap-field"><span class="ap-label">Turns per run</span><input type="number" min={0} max={500} value={form.turns} onChange={num('turns')} /></label>
        <label class="ap-field"><span class="ap-label">Minutes per run</span><input type="number" min={0} max={600} value={form.minutes} onChange={num('minutes')} /></label>
        <label class="ap-field"><span class="ap-label">Cost per run, USD (0: none)</span><input type="number" min={0} step="0.5" value={form.usd} onChange={num('usd')} /></label>
        <label class="ap-field">
          <span class="ap-label">Data it may read</span>
          <select value={form.data} onChange={e => set('data', (e.currentTarget as HTMLSelectElement).value as AssignForm['data'])}>
            <option value="none">no participant data</option>
            <option value="pseudonymised">pseudonymised data</option>
            <option value="participant">participant data</option>
          </select>
        </label>
      </div>
      <label class="ap-check"><input type="checkbox" checked={form.edits} onChange={e => set('edits', (e.currentTarget as HTMLInputElement).checked)} /> May edit and write files (on its own branch)</label>
      <label class="ap-field">
        <span class="ap-label">One shell command pattern it may run (optional)</span>
        <input type="text" value={form.bash} placeholder="python scripts/qc/*" spellcheck={false} onInput={e => set('bash', (e.currentTarget as HTMLInputElement).value)} />
      </label>
      <label class="ap-field">
        <span class="ap-label">Instructions (added to the task's notes)</span>
        <textarea rows={3} value={notes} onInput={e => setNotes((e.currentTarget as HTMLTextAreaElement).value)} placeholder="Use the 0.1–40 Hz data; plot Fz, Cz and Pz." />
      </label>
      <p class="ap-quiet">Claude works on the branch agent/{card?.slug ?? target.slug ?? '…'}, never on yours, never pushes, and stays out of your flowie and the team's hives. Your project's ai_processing decides which data it may read. You review its work before anything is merged.</p>
      <div class="ap-ask__foot">
        <button type="button" class="ap-btn is-quiet" onClick={() => (assignOpen.value = null)}>Cancel <Kbd keys="escape" /></button>
        <button type="submit" class="ap-btn" disabled={busy}>Give it to Claude</button>
      </div>
    </form>
  )
}

export function AssignDialog() {
  const open = assignOpen.value
  return (
    <Dialog open={!!open} onClose={() => (assignOpen.value = null)} label="Give a task to Claude" class="ap-assigndlg" focus="input[type=radio]:checked">
      {open && <AssignBody />}
    </Dialog>
  )
}
