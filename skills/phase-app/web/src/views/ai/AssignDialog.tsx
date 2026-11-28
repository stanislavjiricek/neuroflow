// Give a task to Claude: where it runs (auto: the project's live Claude Code session when there is one, else in the
// background; or either chosen), what it may do (edit files, one Bash pattern), its limits per run (glia's limit
// model) and which data it may read (the project's ai_processing decides on the server). The dialog says where the
// task goes before it is sent; POST /api/ai/give routes it and tasks.py checks the block again.

import { useEffect, useState } from 'preact/hooks'
import { aiApi } from '../../api/ai'
import { api } from '../../store/data'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { DEFAULT_FORM, autoRoute, routeText, type AssignForm } from './ai-model'
import { assignOpen, give } from './ai-store'

type To = 'auto' | 'session' | 'background'

function AssignBody() {
  const target = assignOpen.value!
  const [form, setForm] = useState<AssignForm>(target.form ?? { ...DEFAULT_FORM })
  const [to, setTo] = useState<To>(target.form ? target.form.mode : 'auto')
  const [notes, setNotes] = useState(target.notes ?? '')
  const [busy, setBusy] = useState(false)
  const queue = aiApi.agent()
  useEffect(() => { void queue.load() }, [])
  const card = target.slug ? api.board('project').data.value?.cards.find(c => c.slug === target.slug) : undefined
  const projectName = api.context().data.value?.project?.name ?? null
  const auto = autoRoute(queue.data.value?.live_session)
  const set = <K extends keyof AssignForm>(key: K, value: AssignForm[K]) => setForm({ ...form, [key]: value })
  const num = (key: 'turns' | 'minutes' | 'usd') => (e: Event) => set(key, Math.max(0, Number((e.currentTarget as HTMLInputElement).value) || 0))
  const submit = async () => {
    setBusy(true)
    const result = await give({ ...(target.slug ? { slug: target.slug } : { title: target.title }), notes: notes.trim() || undefined }, to, form)
    setBusy(false)
    if (result) assignOpen.value = null
  }
  const where = to === 'auto' ? auto : to
  return (
    <form class="ap-assign" onSubmit={e => { e.preventDefault(); void submit() }}>
      <h2 class="ap-assign__title">Give “{card?.title ?? target.title ?? target.slug}” to Claude</h2>
      <fieldset class="ap-assign__modes">
        <legend class="ap-label">Where it runs</legend>
        <label class="ap-check"><input type="radio" name="ap-mode" checked={to === 'auto'} onChange={() => setTo('auto')} /> Wherever fits now: {routeText(auto, projectName)}</label>
        <label class="ap-check"><input type="radio" name="ap-mode" checked={to === 'background'} onChange={() => setTo('background')} /> In the background (the app runs it, one task at a time)</label>
        <label class="ap-check"><input type="radio" name="ap-mode" checked={to === 'session'} onChange={() => setTo('session')} /> In my Claude Code session (I start it there)</label>
      </fieldset>
      <p class="ap-assign__route" aria-live="polite">It goes {routeText(where, projectName)}.</p>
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
