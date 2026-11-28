// Run mode: one participant's session and nothing else. The whole window is the checklist of the
// session template, each timed step with its timer, and a line for notes and deviations; every press
// is logged with its time to .neuroflow/experiment/runs/{run}.jsonl. j/k move, x checks, t starts or
// stops the step's timer, n writes a note, d marks a deviation, Esc leaves (the run stays open).

import { useEffect, useRef, useState } from 'preact/hooks'
import { describeError } from '../../api/client'
import { lab, labWrite as send, type Run, type Step } from '../../api/lab'
import { Glyph } from '../../design/Glyph'
import { href, navigate, route } from '../../router'
import { isTyping, register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { toast } from '../../store/toasts'
import { Loading } from '../parts'
import { applyEntry, clock, sections, timerOf, type RunEntry } from './lab-model'
import { State } from './shared'

const OUTCOMES = [
  { id: 'completed', label: 'Completed' },
  { id: 'no-show', label: 'No-show' },
  { id: 'withdrawn', label: 'Withdrawn' },
  { id: '', label: 'Ended, roster unchanged' },
]

export function RunMode({ id }: { id: string }) {
  const q = lab.run(id)
  return (
    <div class="ap-view ap-run" role="region" aria-label="Run mode">
      <Loading q={q} what="the run">
        {run => <RunBody run={run} />}
      </Loading>
    </div>
  )
}

function leave(): void {
  lab.overview().invalidate()
  navigate(href('/lab', { level: route.value.query.get('level') }))
}

function RunBody({ run }: { run: Run }) {
  const q = lab.run(run.id)
  const [focus, setFocusState] = useState(() => Math.max(0, run.steps.findIndex(s => !(s.id in run.checked))))
  // keys read the focused step from a ref: a key pressed before the next render still acts on the right step
  const focusRef = useRef(focus)
  const setFocus = (i: number) => {
    focusRef.current = i
    setFocusState(i)
  }
  const [now, setNow] = useState(() => Date.now())
  const [text, setText] = useState('')
  const [outcome, setOutcome] = useState('completed')
  const noteRef = useRef<HTMLInputElement>(null)
  const ended = !!run.ended

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const log = (entry: RunEntry, said?: string) => {
    const before = q.data.value
    if (!before || before.ended) return
    q.set(applyEntry(before, entry, new Date().toISOString()))
    send.logRun(run.id, entry).then(result => {
      q.set(result)
      if (said) toast(said)
      if (entry.kind === 'end') lab.overview().invalidate()
    }).catch((error: unknown) => {
      q.set(before)
      toast(`Not logged: ${describeError(error)}`, { kind: 'error' })
    })
  }
  const step = (i: number): Step | undefined => run.steps[i]
  const toggle = (s: Step) => log({ kind: s.id in (q.data.value ?? run).checked ? 'uncheck' : 'check', step: s.id })
  const timer = (s: Step) => {
    if (!s.minutes) return
    const t = timerOf(q.data.value ?? run, s, Date.now())
    log({ kind: 'timer', step: s.id, action: t.state === 'running' || t.state === 'over' ? 'stop' : 'start' })
  }
  const write = (kind: 'note' | 'deviation') => {
    const value = text.trim()
    if (!value) {
      noteRef.current?.focus()
      return
    }
    const at = step(focusRef.current)
    log({ kind, text: value, ...(kind === 'deviation' && at ? { step: at.id } : {}) }, kind === 'deviation' ? 'Deviation marked' : 'Note logged')
    setText('')
  }

  useEffect(() => {
    const free = () => !dialogOpen.value && route.value.name === 'lab' && !isTyping(document.activeElement)
    const move = (by: number) => {
      const next = Math.min(run.steps.length - 1, Math.max(0, focusRef.current + by))
      setFocus(next)
      // at once, never in the next frame: a late focus event would set the step back while fast keys move on
      document.querySelector<HTMLElement>(`[data-step="${run.steps[next]?.id}"]`)?.focus()
    }
    return register([
      { id: 'run.down', keys: 'j', label: 'Next step', group: 'Lab', when: free, run: () => move(1) },
      { id: 'run.up', keys: 'k', label: 'Previous step', group: 'Lab', when: free, run: () => move(-1) },
      { id: 'run.check', keys: 'x', label: 'Check or uncheck the step', group: 'Lab', when: free, run: () => { const s = step(focusRef.current); if (s) toggle(s) } },
      { id: 'run.timer', keys: 't', label: 'Start or stop the step’s timer', group: 'Lab', when: free, run: () => { const s = step(focusRef.current); if (s) timer(s) } },
      { id: 'run.note', keys: 'n', label: 'Write a note', group: 'Lab', when: free, run: () => noteRef.current?.focus() },
      { id: 'run.dev', keys: 'd', label: 'Mark a deviation', group: 'Lab', when: free, run: () => noteRef.current?.focus() },
      { id: 'run.leave', keys: 'escape', label: 'Leave run mode (the run stays open)', group: 'Lab', when: () => !dialogOpen.value && route.value.name === 'lab' && !isTyping(document.activeElement), run: leave },
    ])
  })

  const elapsed = (run.ended ? Date.parse(run.ended.at) : now) - Date.parse(run.started)
  return (
    <>
      <header class="ap-run__head">
        <div>
          <p class="ap-label">Run mode · {run.started.slice(0, 10)} · {run.by}</p>
          <h1 class="ap-h1 ap-run__title">{run.title} <span class="ap-mono ap-lab-code">{run.code}</span></h1>
        </div>
        <div class="ap-run__facts">
          <span class="ap-run__clock ap-mono" aria-label={`Elapsed ${clock(elapsed)}`}>{clock(elapsed)}</span>
          <span class="ap-num">{run.done}/{run.total} steps</span>
          {run.deviations.length > 0 && <State glyph="warn" warn word={`${run.deviations.length} ${run.deviations.length === 1 ? 'deviation' : 'deviations'}`} />}
          {ended ? <State glyph="visited" word={`ended${run.ended!.outcome ? `: ${run.ended!.outcome}` : ''}`} /> : <State glyph="current" word="running" />}
          <button type="button" class="ap-btn is-quiet" onClick={leave}>Leave <Kbd keys="escape" /></button>
        </div>
      </header>
      <div class="ap-run__body">
        <ol class="ap-run__steps" aria-label="Checklist">
          {sections(run.steps).map(group => (
            <li key={group.section ?? 'steps'} class="ap-run__section">
              {group.section && <h2 class="ap-label">{group.section}</h2>}
              <ul>
                {group.steps.map(s => {
                  const i = run.steps.indexOf(s)
                  const done = s.id in run.checked
                  const t = s.minutes ? timerOf(run, s, now) : null
                  return (
                    <li key={s.id} class={`ap-run__step${done ? ' is-done' : ''}${i === focus ? ' is-focus' : ''}`}>
                      <button type="button" role="checkbox" aria-checked={done} data-step={s.id} disabled={ended} tabIndex={i === focus ? 0 : -1}
                        class="ap-run__check" onFocus={() => setFocus(i)} onClick={() => { setFocus(i); toggle(s) }}>
                        <Glyph name={done ? 'visited' : 'not-started'} />
                        <span class="ap-run__text">{s.text}</span>
                        <span class="ap-sr">{done ? ', done' : ', to do'}</span>
                      </button>
                      {t && (
                        <button type="button" class={`ap-run__timer is-${t.state}`} disabled={ended} onClick={() => { setFocus(i); timer(s) }}>
                          <span class="ap-sr">{t.state === 'running' || t.state === 'over' ? 'Stop' : 'Start'} the {s.minutes} minute timer: </span>
                          <Glyph name={t.state === 'over' ? 'warn' : t.state === 'running' ? 'current' : t.state === 'stopped' ? 'visited' : 'not-started'} />
                          <span class="ap-mono">{t.state === 'idle' ? `${s.minutes}:00` : clock(t.left)}</span>
                          <span>{t.state === 'idle' ? (ended ? 'not timed' : 'start') : t.state === 'running' ? 'running' : t.state === 'over' ? 'over time' : 'stopped'}</span>
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            </li>
          ))}
        </ol>
        <aside class="ap-run__side" aria-label="Notes and deviations">
          {!ended && (
            <form class="ap-run__note" onSubmit={e => { e.preventDefault(); write('note') }}>
              <label class="ap-field"><span class="ap-label">Note or deviation <Kbd keys="n" /></span>
                <input ref={noteRef} type="text" value={text} maxLength={500} placeholder="what happened (no names, no contact details)"
                  onInput={e => setText((e.currentTarget as HTMLInputElement).value)}
                  onKeyDown={e => { if (e.key === 'Escape') (e.currentTarget as HTMLInputElement).blur() }} />
              </label>
              <div class="ap-run__buttons">
                <button type="submit" class="ap-btn is-quiet">Log note</button>
                <button type="button" class="ap-btn is-quiet" onClick={() => write('deviation')}>Mark deviation</button>
              </div>
            </form>
          )}
          <ul class="ap-run__log">
            {[...run.deviations.map(n => ({ ...n, dev: true })), ...run.notes.map(n => ({ ...n, dev: false }))]
              .sort((a, b) => a.at.localeCompare(b.at)).map(n => (
                <li key={`${n.at}-${n.text}`} class={n.dev ? 'is-dev' : undefined}>
                  <span class="ap-mono ap-quiet">{n.at.slice(11, 16)}</span>
                  {n.dev ? <State glyph="warn" warn word="deviation" /> : <span class="ap-quiet">note</span>}
                  <span>{n.text}</span>
                </li>
              ))}
          </ul>
          {!ended && (
            <form class="ap-run__end" onSubmit={e => { e.preventDefault(); log({ kind: 'end', outcome: outcome || null }, 'Run ended') }}>
              <label class="ap-field"><span class="ap-label">End the run</span>
                <select value={outcome} onChange={e => setOutcome((e.currentTarget as HTMLSelectElement).value)}>
                  {OUTCOMES.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
              <button type="submit" class="ap-btn">End run</button>
            </form>
          )}
        </aside>
      </div>
    </>
  )
}
