// Lab ops (A8): the overview (the ethics gate, the consent cap and its history, starting a run, the
// session templates, recent runs), the coded roster, the slot planner, resources and people. Run mode
// takes the whole window (RunMode.tsx). Participants appear by code; identities stay on this machine.
// 1–5 switch tabs.

import { useEffect, useState } from 'preact/hooks'
import { lab, labWrite as send, ROSTER_STATUSES, type LabOverview, type LabProject, type RosterRow, type RosterStatus } from '../../api/lab'
import { Glyph } from '../../design/Glyph'
import { href, navigate, route } from '../../router'
import { register } from '../../shell/keys'
import { Kbd, Link } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { Loading, PageHead, Section } from '../parts'
import { STARTER_TEMPLATE, STATUS_GLYPH, TABS, tabOf } from './lab-model'
import { People, Resources, Slots } from './LabHive'
import { RunMode } from './RunMode'
import { askAttr } from '../ai/ask-object'
import { GateLine, State, labWrite } from './shared'
import './lab.css'

export function Lab({ peek = false }: { peek?: boolean }) {
  const q = route.value.query
  const tab = tabOf(q.get('tab'))
  const runId = q.get('run')
  useEffect(() => {
    if (peek) return
    return register(TABS.map((t, i) => ({
      id: `lab.tab.${t.id}`, keys: String(i + 1), label: `Lab: ${t.label}`, group: 'Lab' as const,
      when: () => !dialogOpen.value && route.value.name === 'lab' && tabOf(route.value.query.get('tab')) !== 'run',
      run: () => navigate(href('/lab', { tab: t.id === 'overview' ? null : t.id, level: route.value.query.get('level') })),
    })))
  }, [peek])
  if (tab === 'run' && runId && !peek) return <RunMode id={runId} />
  const overview = lab.overview()
  return (
    <div class="ap-view ap-lab">
      <Loading q={overview} what="the lab">
        {data => (
          <>
            <PageHead title="Lab ops" sub={data.project ? <GateLine gate={data.project.gate} /> : 'Resources, bookings and the people of your hives'} />
            <nav class="ap-tabs" aria-label="Lab views">
              {TABS.map((t, i) => (
                <Link key={t.id} to={href('/lab', { tab: t.id === 'overview' ? null : t.id, level: q.get('level') })}
                  class={`ap-tab${tab === t.id ? ' is-current' : ''}`} aria-current={tab === t.id ? 'page' : undefined}>
                  {t.label} <Kbd keys={String(i + 1)} />
                </Link>
              ))}
            </nav>
            {tab === 'overview' && <Overview data={data} />}
            {tab === 'roster' && <Roster data={data} />}
            {tab === 'slots' && <Slots data={data} />}
            {tab === 'resources' && <Resources data={data} />}
            {tab === 'people' && <People data={data} />}
          </>
        )}
      </Loading>
    </div>
  )
}

function NoProject() {
  return (
    <div class="ap-empty">
      <p>Run mode, session templates and the participant roster belong to a project, and this window was opened outside one.</p>
      <p class="ap-quiet">Open <span class="ap-mono">/neuroflow:app</span> in the project's folder; the hive tabs work from here.</p>
    </div>
  )
}

// ── overview ───────────────────────────────────────────────────────────────────────────────

function Overview({ data }: { data: LabOverview }) {
  const p = data.project
  if (!p) return <NoProject />
  return (
    <div class="ap-lab-grid">
      <StartRun project={p} screen={data.screen} />
      <CapPanel project={p} />
      <Section label="Recent runs">
        {p.runs.length === 0 ? <p class="ap-quiet">No run yet. A run logs each checked step, timer, note and deviation with its time.</p> : (
          <ul class="ap-lab-runs">
            {p.runs.slice(0, 8).map(r => (
              <li key={r.id}>
                <Link to={href('/lab', { tab: 'run', run: r.id })} class="ap-lab-runs__link">
                  <span class="ap-mono">{r.started.slice(0, 10)}</span>
                  <span class="ap-mono ap-lab-code">{r.code}</span>
                  <span class="ap-lab-runs__title">{r.title}</span>
                </Link>
                <span class="ap-num">{r.done}/{r.total}</span>
                {r.deviations > 0 ? <State glyph="warn" warn word={`${r.deviations} ${r.deviations === 1 ? 'deviation' : 'deviations'}`} /> : <span class="ap-quiet">no deviation</span>}
                {r.ended ? <State glyph="visited" word={r.ended.outcome ?? 'ended'} /> : <State glyph="current" word="open" />}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Templates project={p} screen={data.screen} />
    </div>
  )
}

function StartRun({ project, screen }: { project: LabProject; screen: boolean }) {
  const codes = project.roster.filter(r => r.status !== 'withdrawn' && r.status !== 'excluded')
  const firstScheduled = codes.find(r => r.status === 'scheduled')?.code
  const [template, setTemplate] = useState(project.templates[0]?.slug ?? '')
  const [code, setCode] = useState(firstScheduled ?? codes[0]?.code ?? '')
  const blocked = !project.gate.open ? 'The ethics gate is closed.' : !project.templates.length ? 'Add a session template first.' : !codes.length ? 'Add a code to the roster first.' : screen ? 'Not on a shared screen.' : null
  const start = async () => {
    const run = await labWrite(send.startRun(template, code), `Run started for ${code}`)
    if (run && 'id' in run) navigate(href('/lab', { tab: 'run', run: run.id }))
  }
  return (
    <Section label="Start a run" class="ap-lab-start">
      <form class="ap-lab-form" onSubmit={e => { e.preventDefault(); if (!blocked) void start() }}>
        <label class="ap-field"><span class="ap-label">Session template</span>
          <select value={template} onChange={e => setTemplate((e.currentTarget as HTMLSelectElement).value)}>
            {project.templates.map(t => <option key={t.slug} value={t.slug}>{t.title}{t.minutes ? ` · ${t.minutes} min` : ''}</option>)}
          </select>
        </label>
        <label class="ap-field"><span class="ap-label">Participant code</span>
          <select value={code} onChange={e => setCode((e.currentTarget as HTMLSelectElement).value)}>
            {codes.map(r => <option key={r.code} value={r.code}>{r.code} · {r.status}</option>)}
          </select>
        </label>
        <button type="submit" class="ap-btn" disabled={!!blocked}>Start run mode</button>
      </form>
      <p class="ap-quiet">{blocked ?? 'Run mode fills the window: the checklist, timers, notes and deviations, nothing else. Participants see only the validated paradigm software, never this page.'}</p>
    </Section>
  )
}

function CapPanel({ project }: { project: LabProject }) {
  const { cap, counted, left, history } = project.cap
  const pct = cap ? Math.min(100, Math.round((counted / cap) * 100)) : 0
  return (
    <Section label="Consent cap">
      {cap === null ? (
        <p class="ap-quiet"><span class="ap-num">{counted}</span> participants consented. The approval records no cap: <span class="ap-mono">participant_cap</span> in the ethics record, written by <span class="ap-mono">/neuroflow:ethics</span>.</p>
      ) : (
        <>
          <div class="ap-lab-meter" role="meter" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={counted} aria-label="Participants consented, against the approval's cap">
            <span style={{ width: `${pct}%` }} />
          </div>
          <p class="ap-lab-cap">
            <span class="ap-num">{counted}</span> of <span class="ap-num">{cap}</span> consented ·{' '}
            {left !== null && left <= 0 ? <State glyph="warn" warn word="cap reached: a new consent needs an amendment" /> : left !== null && left <= 3 ? <State glyph="soon" word={`${left} left`} /> : <span>{left} left</span>}
          </p>
        </>
      )}
      {history.length > 0 && (
        <>
          <h3 class="ap-label ap-sub">Cap history</h3>
          <ol class="ap-lab-history">
            {history.map((h, i) => (
              <li key={`${h.commit ?? 'now'}-${i}`}>
                <span class="ap-mono">{h.at ?? 'not committed'}</span>
                <span>{h.from === null ? <>set to <b>{h.cap}</b></> : <><span class="ap-num">{h.from}</span> → <b>{h.cap ?? 'none'}</b></>}</span>
                <span class="ap-quiet ap-mono">{h.approval_id ?? ''}{h.commit ? ` · ${h.commit}` : ''}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </Section>
  )
}

function Templates({ project, screen }: { project: LabProject; screen: boolean }) {
  const [editing, setEditing] = useState(false)
  const [slug, setSlug] = useState('eeg-session')
  const [text, setText] = useState(STARTER_TEMPLATE)
  const save = async () => {
    const done = await labWrite(send.template(slug, text), `Saved the session template ${slug}`)
    if (done) setEditing(false)
  }
  return (
    <Section label="Session templates" aside={!screen && !editing ? <button type="button" class="ap-btn is-small is-quiet" onClick={() => setEditing(true)}>New template</button> : undefined}>
      {project.templates.length === 0 && !editing && <p class="ap-quiet">No template yet. A template is a Markdown checklist in .neuroflow/experiment/session-templates/: ## sections, - [ ] steps, and (10 min) at a step's end for a timer.</p>}
      <ul class="ap-lab-templates">
        {project.templates.map(t => (
          <li key={t.slug}>
            <span class="ap-lab-templates__title">{t.title}</span>
            <span class="ap-mono ap-quiet">{t.slug}.md</span>
            <span class="ap-quiet">{t.steps} steps{t.minutes ? ` · ${t.minutes} min timed` : ''}</span>
          </li>
        ))}
      </ul>
      {editing && (
        <form class="ap-lab-editor" onSubmit={e => { e.preventDefault(); void save() }}>
          <label class="ap-field"><span class="ap-label">File name</span>
            <input type="text" value={slug} pattern="[a-z0-9][a-z0-9\-]{0,62}" onInput={e => setSlug((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <label class="ap-field"><span class="ap-label">Checklist (Markdown)</span>
            <textarea rows={14} value={text} onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <div class="ap-lab-form__foot">
            <button type="button" class="ap-btn is-quiet" onClick={() => setEditing(false)}>Cancel</button>
            <button type="submit" class="ap-btn">Save template</button>
          </div>
        </form>
      )}
    </Section>
  )
}

// ── roster ─────────────────────────────────────────────────────────────────────────────────

function Roster({ data }: { data: LabOverview }) {
  const p = data.project
  const [reveal, setReveal] = useState(false)
  const [code, setCode] = useState('')
  const [status, setStatus] = useState<RosterStatus>('scheduled')
  const [group, setGroup] = useState('')
  const identities = reveal && !data.screen && p ? lab.identity() : null
  useEffect(() => {
    if (identities) void identities.load(true)
  }, [reveal])
  if (!p) return <NoProject />
  const names = identities?.data.value?.codes ?? {}
  const add = () => {
    const c = code.trim()
    if (!c) return
    void labWrite(send.roster({ code: c, status, group: group.trim() || null }), `${c}: ${status}`).then(r => r && setCode(''))
  }
  return (
    <div class="ap-lab-roster">
      <p class="ap-lab-note"><Glyph name="mark" /> Participants appear here by code only. The link between a code and a person stays on this machine, in ~/.neuroflow/private/participants/, outside every repository, and never reaches a model unless the project's ai_processing allows it.</p>
      <Section label={`Roster · ${p.roster.length} codes`} aside={!data.screen ? (
        <label class="ap-lab-switch"><input type="checkbox" checked={reveal} onChange={e => setReveal((e.currentTarget as HTMLInputElement).checked)} /> Show identities on this machine</label>
      ) : <span class="ap-quiet">identities hidden on a shared screen</span>}>
        <div class="ap-tablewrap">
          <table class="ap-table ap-lab-table">
            <thead><tr><th scope="col">Code</th><th scope="col">Status</th><th scope="col">Group</th><th scope="col">Slot</th><th scope="col">Last change</th>{reveal && <th scope="col">Identity (local)</th>}{!data.screen && <th scope="col"><span class="ap-sr">Change</span></th>}</tr></thead>
            <tbody>
              {p.roster.map(r => <RosterLine key={r.code} row={r} reveal={reveal} name={names[r.code]} screen={data.screen} />)}
            </tbody>
          </table>
        </div>
      </Section>
      {!data.screen && (
        <Section label="Add a code">
          <form class="ap-lab-form" onSubmit={e => { e.preventDefault(); add() }}>
            <label class="ap-field"><span class="ap-label">Code</span><input type="text" value={code} placeholder="sub-17" autocomplete="off" onInput={e => setCode((e.currentTarget as HTMLInputElement).value)} /></label>
            <label class="ap-field"><span class="ap-label">Status</span>
              <select value={status} onChange={e => setStatus((e.currentTarget as HTMLSelectElement).value as RosterStatus)}>
                {ROSTER_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label class="ap-field"><span class="ap-label">Group</span><input type="text" value={group} placeholder="a" onInput={e => setGroup((e.currentTarget as HTMLInputElement).value)} /></label>
            <button type="submit" class="ap-btn">Add</button>
          </form>
          <p class="ap-quiet">Scheduling, consenting and completing a code need the ethics gate open; a withdrawal is always recorded. A consent beyond the approval's cap is refused.</p>
        </Section>
      )}
    </div>
  )
}

function RosterLine({ row, reveal, name, screen }: { row: RosterRow; reveal: boolean; name?: string; screen: boolean }) {
  const [label, setLabel] = useState(name ?? '')
  useEffect(() => setLabel(name ?? ''), [name])
  const set = (status: RosterStatus) => void labWrite(send.roster({ code: row.code, status }), `${row.code}: ${status}`)
  return (
    <tr data-ask={askAttr({ kind: 'person', id: row.code, title: `${row.code} (${row.status})`, level: 'project' })}>
      <th scope="row" class="ap-mono ap-lab-code">{row.code}</th>
      <td><State glyph={STATUS_GLYPH[row.status]} word={row.status} warn={row.status === 'no-show'} /></td>
      <td class="ap-mono">{row.group ?? '·'}</td>
      <td class="ap-mono">{row.slot ? `${row.slot.start.slice(0, 10)} ${row.slot.start.slice(11, 16)}` : '·'}</td>
      <td class="ap-quiet">{row.at?.slice(0, 10)} · {row.by}</td>
      {reveal && (
        <td>
          <form class="ap-lab-ident" onSubmit={e => { e.preventDefault(); void labWrite(send.identity(row.code, label.trim() || null), label.trim() ? `Kept on this machine: ${row.code}` : `Removed the identity of ${row.code}`).then(() => lab.identity().invalidate()) }}>
            <input type="text" aria-label={`Identity of ${row.code}, kept on this machine`} value={label} placeholder="name or key-store record" onInput={e => setLabel((e.currentTarget as HTMLInputElement).value)} />
            <button type="submit" class="ap-btn is-small is-quiet">Keep</button>
          </form>
        </td>
      )}
      {!screen && (
        <td>
          <select class="ap-lab-select" aria-label={`Change the status of ${row.code}`} value="" onChange={e => { const v = (e.currentTarget as HTMLSelectElement).value as RosterStatus; if (v) set(v) }}>
            <option value="">Change…</option>
            {ROSTER_STATUSES.filter(s => s !== row.status).map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </td>
      )}
    </tr>
  )
}
