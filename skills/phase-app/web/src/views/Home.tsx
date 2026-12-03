// Home: the projects on this machine, each with its mini ring, phase, next deadline, open tasks and
// glia state; the person's other machines (machines: in user.yaml), each with whether it answers and, when not,
// why (the VPN?), its projects with their git state and Claude's work there; the person's glias (glias: in
// user.yaml), each alive or last seen, with what it does and what needs the person; then the flowie and the hives.

import { useEffect } from 'preact/hooks'
import { machinesApi, type Machine } from '../api/machines'
import { CLOSED, columnsOf } from '../api/normalize'
import type { Board, GliaState, HomeLevel, HomeProject } from '../api/types'
import { Glyph } from '../design/Glyph'
import { MiniRing } from '../design/rings'
import { phaseIndex } from '../design/phases'
import { when } from '../lib/dates'
import { href } from '../router'
import { Link } from '../shell/Link'
import { api } from '../store/data'
import { checkMachines } from './ai/ai-store'
import { GliasSection } from './Glias'
import { HiveScope } from './HiveScope'
import { MACHINE_STATE, gitWords, machineWords, workWords } from './machines-model'
import { Due, LevelLabel, Loading, PageHead, Section } from './parts'

const GLIA_WORD: Record<GliaState, string> = {
  off: 'glia off', idle: 'glia ready', running: 'glia running', paused: 'glia paused', attention: 'glia needs you',
}

function ProjectCard({ p, peek }: { p: HomeProject; peek: boolean }) {
  const to = p.here ? href('/project') : href('/board', { level: 'flowie', project: p.card })
  return (
    <li class={`ap-pcard${p.here ? ' is-here' : ''}`}>
      <Link to={to} class="ap-pcard__link" peek={!peek}>
        <MiniRing phase={p.phase} visited={p.visited} size={56} label={`${p.phase}, phase ${phaseIndex(p.phase) + 1} of 19`} />
        <div class="ap-pcard__main">
          <div class="ap-pcard__name">{p.name}{p.here && <span class="ap-chip">this folder</span>}</div>
          <div class="ap-pcard__phase">{p.phase}</div>
        </div>
      </Link>
      <dl class="ap-pcard__facts">
        <div><dt>Next</dt><dd>{p.next_deadline ? <><Due date={p.next_deadline.date} withWord /> <span class="ap-pcard__what">{p.next_deadline.title}</span></> : <span class="ap-quiet">no deadline</span>}</dd></div>
        <div><dt>Open</dt><dd><span class="ap-num">{p.open_tasks}</span> {p.open_tasks === 1 ? 'task' : 'tasks'}</dd></div>
        <div><dt>glia</dt><dd class={`ap-glia is-${p.glia ?? 'none'}`}>{p.glia ? GLIA_WORD[p.glia] : <span class="ap-quiet">not set up</span>}</dd></div>
      </dl>
    </li>
  )
}

function MachineCard({ m }: { m: Machine }) {
  const s = MACHINE_STATE[m.state]
  const stale = m.state !== 'ok' && m.projects.length > 0
  const busy = m.running + m.needs > 0
  return (
    <li class={`ap-mcard is-${m.state}`} data-machine={m.label}>
      <div class="ap-mcard__head">
        <h3 class="ap-mcard__name">{m.label}</h3>
        <span class={`ap-mcard__state is-${m.state}`}><Glyph name={s.glyph} /> {machineWords(m)}</span>
      </div>
      <p class="ap-mcard__meta">
        <span class="ap-mono">ssh {m.ssh}</span>
        <span>{m.last_seen ? `seen ${when(m.last_seen)}` : 'never reached'}</span>
        {m.state === 'ok' && <span>{workWords(m)}</span>}
        {m.state === 'ok' && busy && <Link to={href('/ai')} class="ap-mcard__link">In the command centre</Link>}
      </p>
      {m.state === 'ok' && !m.agent_remote && <p class="ap-mcard__note"><Glyph name="warn" /> agent_remote is off there: Claude takes no task from you on {m.label}.</p>}
      {m.state === 'ok' && !m.claude && <p class="ap-mcard__note"><Glyph name="warn" /> Claude Code was not found there.</p>}
      {m.projects.length > 0
        ? (
          <>
            {stale && <p class="ap-mcard__stale">As last seen:</p>}
            <ul class="ap-mcard__projects">
              {m.projects.map(p => (
                <li key={p.project} class="ap-mcard__project">
                  <span class="ap-mcard__pname">{p.name}</span>
                  <span class="ap-mcard__git ap-mono">{gitWords(p)}</span>
                  <span class="ap-mcard__work"><span class="ap-num">{p.tasks_open}</span> open{p.running || p.needs || p.queued ? ` · ${workWords(p)}` : ''}</span>
                </li>
              ))}
            </ul>
          </>
        )
        : <p class="ap-mcard__stale">{m.state === 'ok' ? 'No project registered there (local-projects.json).' : m.state === 'unknown' ? 'It is checked while the app is open, every minute.' : 'No project seen there yet.'}</p>}
      <div class="ap-mcard__acts">
        <button type="button" class="ap-btn is-quiet is-small" disabled={m.probing} onClick={() => void checkMachines(m.label)}>{m.probing ? 'Checking…' : 'Check now'}</button>
      </div>
    </li>
  )
}

/** The person's other machines: a card each, from the server's last probe (it never waits for ssh). */
function Machines() {
  const q = machinesApi.list()
  useEffect(() => { void q.load() }, [])
  const data = q.data.value
  if (!data || (data.machines.length === 0 && data.ignored.length === 0)) return null
  return (
    <Section label="Machines" aside={<span class="ap-num">{data.machines.length}</span>}>
      {data.machines.length > 0 && <ul class="ap-mcards">{data.machines.map(m => <MachineCard key={m.label} m={m} />)}</ul>}
      {data.ignored.map(i => <p key={`${i.label}-${i.ssh}`} class="ap-mcard__note"><Glyph name="warn" /> machines: in user.yaml, “{i.label || i.ssh}” is ignored: {i.why}.</p>)}
    </Section>
  )
}

function LevelRow({ level, levelKey, kind }: { level: HomeLevel; levelKey: string; kind: string }) {
  return (
    <li class="ap-lrow">
      <Link to={href('/board', { level: levelKey })} class="ap-lrow__link">
        <span class="ap-lrow__kind">{kind}</span>
        <span class="ap-lrow__name"><LevelLabel level={levelKey} name={level.name} /></span>
      </Link>
      <span class="ap-lrow__fact"><span class="ap-num">{level.open_tasks}</span> open</span>
      <span class="ap-lrow__fact">{level.next_deadline ? <><Due date={level.next_deadline.date} withWord /> {level.next_deadline.title}</> : <span class="ap-quiet">nothing due</span>}</span>
      {level.next_meeting && <span class="ap-lrow__fact">meeting <Due date={level.next_meeting.date} /></span>}
    </li>
  )
}

/** A level's row from its board when the server sends no summary: open tasks and the nearest due date. */
export function levelSummary(key: string, name: string, board: Board | undefined): HomeLevel | null {
  if (!board) return null
  const closed = new Set(columnsOf(board).filter(c => c.archive || c.closed || CLOSED.includes(c.id)).map(c => c.id))
  const open = board.cards.filter(c => !closed.has(c.column))
  const next = open.filter(c => c.due).sort((a, b) => a.due!.localeCompare(b.due!))[0]
  return { key, name, open_tasks: open.length, next_deadline: next ? { date: next.due!, title: next.title } : null }
}

export function Home({ peek = false }: { peek?: boolean }) {
  const q = api.home()
  const ctx = api.context().data.value
  useEffect(() => {
    if (ctx?.flowie && !ctx.screen) void api.board('flowie').load()
    for (const h of ctx?.hives ?? []) void api.board(`hive:${h.key}`).load()
  }, [ctx?.context, (ctx?.hives ?? []).map(h => h.key).join(' ')])
  const flowie = !ctx?.screen && ctx?.flowie ? levelSummary('flowie', 'flowie', api.board('flowie').data.value) : null
  const hives = (ctx?.hives ?? []).map(h => levelSummary(h.key, h.name, api.board(`hive:${h.key}`).data.value)).filter((h): h is HomeLevel => !!h)
  return (
    <div class="ap-view ap-home">
      <PageHead title="Home" sub={ctx?.project ? `Opened in ${ctx.project.name}` : 'Opened outside a project'} />
      <Loading q={q} what="your projects">
        {home => (
          <>
            <Section label="Projects on this machine">
              {home.projects.length === 0
                ? <p class="ap-empty">No project on this machine yet. Run /neuroflow:neuroflow in a project folder to start one.</p>
                : <ul class="ap-pcards">{home.projects.map(p => <ProjectCard key={p.card} p={p} peek={peek} />)}</ul>}
            </Section>
            {!ctx?.screen && <Machines />}
            {!ctx?.screen && <GliasSection />}
            <Section label="flowie and hives" aside={<HiveScope />}>
              <ul class="ap-lrows">
                {(home.flowie ?? flowie) && !ctx?.screen && <LevelRow level={(home.flowie ?? flowie)!} levelKey="flowie" kind="flowie" />}
                {(home.hives ?? hives).map(h => <LevelRow key={h.key} level={h} levelKey={`hive:${h.key}`} kind="hive" />)}
                {!ctx?.flowie && !ctx?.hives.length && <li class="ap-quiet">No flowie or hive linked. /neuroflow:flowie --link connects yours.</li>}
              </ul>
            </Section>
          </>
        )}
      </Loading>
    </div>
  )
}
