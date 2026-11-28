// Project: the big phase ring (pick a dot to read that phase's decisions and sessions), what
// needs attention, the deadlines on a timeline, recent decisions and the suggested next step, which
// goes to Claude Code through the bridge.

import type { Deadline, Decision, IntegrityItem, Project as ProjectData } from '../api/types'
import { Glyph } from '../design/Glyph'
import { PhaseRing } from '../design/PhaseRing'
import { STATE_WORD, phaseCommand, type PhaseState } from '../design/phases'
import { addDays, daysBetween, shortDate, todayIso, urgency, urgencyGlyph, when } from '../lib/dates'
import { href, navigate, route } from '../router'
import { sendToClaude } from '../shell/bridge'
import { Kbd } from '../shell/Link'
import { api } from '../store/data'
import { Due, Loading, PageHead, Section } from './parts'
import { FixThis } from './ai/parts'
import { askAttr } from './ai/ask-object'

const INTEGRITY_GLYPH = { ok: 'visited', warn: 'warn', fail: 'warn', info: 'none' } as const

function Integrity({ items }: { items: IntegrityItem[] }) {
  return (
    <ul class="ap-integrity">
      {items.map(i => (
        <li key={i.id} class={`is-${i.state}`}>
          <Glyph name={INTEGRITY_GLYPH[i.state]} />
          <span class="ap-integrity__label">{i.label}</span>
          <span class="ap-integrity__detail">{i.detail}</span>
        </li>
      ))}
    </ul>
  )
}

/** The deadlines on a ruler: a week back to six weeks ahead, today marked, one tick a day. */
export function Timeline({ deadlines, today = todayIso() }: { deadlines: Deadline[]; today?: string }) {
  const from = -7
  const to = 42
  const span = to - from
  const sorted = [...deadlines].sort((a, b) => a.date.localeCompare(b.date))
  const x = (date: string) => ((Math.min(Math.max(daysBetween(today, date), from), to) - from) / span) * 100
  return (
    <div class="ap-timeline">
      <div class="ap-timeline__ruler" aria-hidden="true">
        {Array.from({ length: span + 1 }, (_, i) => {
          const day = from + i
          const major = (day % 7) === 0
          return <span key={i} class={`ap-timeline__tick${major ? ' is-major' : ''}${day === 0 ? ' is-today' : ''}`} style={{ left: `${(i / span) * 100}%` }} />
        })}
        <span class="ap-timeline__now" style={{ left: `${(-from / span) * 100}%` }}>today</span>
        {sorted.map((d, i) => (
          <span key={i} class={`ap-timeline__mark is-${urgency(d.date, today)}`} style={{ left: `${x(d.date)}%` }} title={`${d.title}, ${shortDate(d.date)}`}>
            <Glyph name={urgencyGlyph(urgency(d.date, today))} />
          </span>
        ))}
        <span class="ap-timeline__edge is-start">{shortDate(addDays(today, from))}</span>
        <span class="ap-timeline__edge is-end">{shortDate(addDays(today, to))}</span>
      </div>
      <ol class="ap-timeline__list">
        {sorted.map((d, i) => (
          <li key={i}>
            <Due date={d.date} today={today} withWord />
            <span class="ap-timeline__title">{d.title}</span>
            {d.kind && <span class="ap-timeline__kind">{d.kind}</span>}
          </li>
        ))}
      </ol>
    </div>
  )
}

function Decisions({ items, empty }: { items: Decision[]; empty: string }) {
  if (!items.length) return <p class="ap-quiet">{empty}</p>
  return (
    <ul class="ap-decisions">
      {items.map((d, i) => (
        <li key={i} tabIndex={0} data-ask={askAttr({ kind: 'decision', id: `${d.phase ?? 'general'}@${d.at}`, title: d.statement, level: 'project' })}>
          <p class="ap-decisions__statement">{d.statement}</p>
          {d.reasoning && <p class="ap-decisions__why">{d.reasoning}</p>}
          <p class="ap-decisions__meta"><span>{when(d.at)}</span>{d.phase && <span>{d.phase}</span>}<span>{d.source}</span>{d.drafted_by && <span>drafted by the {d.drafted_by}{d.approved_by ? ', approved' : ''}</span>}</p>
        </li>
      ))}
    </ul>
  )
}

function PhasePanel({ project, phase }: { project: ProjectData; phase: string }) {
  const info = project.phases.find(p => p.id === phase)
  const state: PhaseState = info?.state ?? 'not-started'
  const reasoning = api.reasoning(phase)
  if (reasoning.data.value === undefined && !reasoning.loading.value && !reasoning.error.value) void reasoning.load()
  const decisions = reasoning.data.value?.entries ?? project.decisions.filter(d => d.phase === phase)
  return (
    <div class="ap-phasepanel" aria-live="polite">
      <div class="ap-phasepanel__head">
        <h2 class="ap-h2">{phase}</h2>
        <span class={`ap-state is-${state}`}><Glyph name={state === 'not-started' ? 'not-started' : state} /> {STATE_WORD[state]}</span>
      </div>
      <button type="button" class="ap-btn is-quiet" onClick={() => void sendToClaude(phaseCommand(phase))}>Run {phaseCommand(phase)} in Claude Code</button>
      {info?.outputs?.length ? <><h3 class="ap-label">Outputs</h3><ul class="ap-files">{info.outputs.map(o => <li key={o}>{o}</li>)}</ul></> : null}
      <h3 class="ap-label">Decisions</h3>
      <Decisions items={decisions} empty="No decisions logged for this phase." />
      <h3 class="ap-label">Sessions</h3>
      {info?.sessions?.length
        ? <ul class="ap-sessions">{info.sessions.map((s, i) => <li key={i}><span class="ap-sessions__at">{when(s.at)}</span> {s.text}</li>)}</ul>
        : <p class="ap-quiet">No sessions in this phase.</p>}
    </div>
  )
}

export function Project({ peek = false }: { peek?: boolean }) {
  const q = api.project()
  const ctx = api.context().data.value
  if (ctx && !ctx.project) {
    return (
      <div class="ap-view">
        <PageHead title="Project" />
        <p class="ap-empty">The app was opened outside a project. Open it from a project folder with /neuroflow:app to see that project here.</p>
      </div>
    )
  }
  return (
    <div class="ap-view ap-project">
      <Loading q={q} what="the project">
        {project => {
          const selected = route.value.query.get('phase') ?? project.phase
          const select = (id: string) => {
            if (peek) return
            navigate(href('/project', { phase: id === project.phase ? null : id }), { replace: true })
          }
          const recent = [...project.decisions].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 4)
          return (
            <>
              <PageHead title={project.name} sub={<>Card <span class="ap-mono">{project.card ?? ctx?.project?.card ?? 'none'}</span> · current phase <span class="ap-mono">{project.phase}</span></>} />
              <div class="ap-project__top">
                <div class="ap-project__ring">
                  <PhaseRing
                    phases={project.phases}
                    selected={selected}
                    onSelect={select}
                    caption={p => {
                      const n = project.phases.find(x => x.id === p.id)
                      const count = n?.sessions?.length ?? 0
                      return count ? `${count} ${count === 1 ? 'session' : 'sessions'}` : 'no sessions'
                    }}
                  />
                  <p class="ap-ring__hint"><Kbd keys="h" /> <Kbd keys="l" /> or the arrows move round the ring once a dot has the focus</p>
                </div>
                <PhasePanel project={project} phase={selected} />
              </div>
              {project.next && (
                <Section label="Suggested next step" class="ap-next">
                  <div class="ap-next__body">
                    <div>
                      <p class="ap-next__cmd">{project.next.command}</p>
                      <p class="ap-next__why">{project.next.why}</p>
                    </div>
                    <button type="button" class="ap-btn" onClick={() => void sendToClaude(project.next!.command)} aria-keyshortcuts="Shift+N">
                      Send to Claude Code <Kbd keys="shift+n" />
                    </button>
                  </div>
                </Section>
              )}
              <div class="ap-project__grid">
                <Section label="Needs attention">
                  {project.attention.length
                    ? <ul class="ap-attention">{project.attention.map((a, i) => (
                      <li key={i} class={`is-${a.severity ?? 'info'}`} data-ask={askAttr({ kind: 'finding', id: `attention-${i + 1}`, title: a.text, level: 'project', project: ctx?.project?.card })}><Glyph name={a.severity === 'info' ? 'none' : 'warn'} /> <span>{a.text}</span> <FixThis kind="attention" text={a.text} /></li>
                    ))}</ul>
                    : <p class="ap-quiet">Nothing needs you here.</p>}
                  <h3 class="ap-label ap-sub">Integrity</h3>
                  <Integrity items={project.integrity} />
                </Section>
                <Section label="Deadlines">
                  <Timeline deadlines={project.deadlines} />
                </Section>
                <Section label="Recent decisions">
                  <Decisions items={recent} empty="No decisions logged yet." />
                </Section>
                <Section label="Recent sessions">
                  <ul class="ap-sessions">{project.sessions.slice(0, 5).map((s, i) => <li key={i}><span class="ap-sessions__at">{when(s.at)}</span> <span class="ap-mono ap-quiet">[{s.phase}]</span> {s.text}</li>)}</ul>
                </Section>
              </div>
            </>
          )
        }}
      </Loading>
    </div>
  )
}

