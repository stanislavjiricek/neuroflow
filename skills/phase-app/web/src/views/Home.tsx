// Home: the projects on this machine, each with its mini ring, phase, next deadline, open tasks and
// glia state; then the flowie and the hives.

import { useEffect } from 'preact/hooks'
import { CLOSED, columnsOf } from '../api/normalize'
import type { Board, GliaState, HomeLevel, HomeProject } from '../api/types'
import { MiniRing } from '../design/rings'
import { phaseIndex } from '../design/phases'
import { href } from '../router'
import { Link } from '../shell/Link'
import { api } from '../store/data'
import { Due, Loading, PageHead, Section } from './parts'

const GLIA_WORD: Record<GliaState, string> = {
  off: 'glia off', idle: 'glia watching', running: 'glia running', paused: 'glia paused', attention: 'glia needs you',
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

function LevelRow({ level, levelKey, kind }: { level: HomeLevel; levelKey: string; kind: string }) {
  return (
    <li class="ap-lrow">
      <Link to={href('/board', { level: levelKey })} class="ap-lrow__link">
        <span class="ap-lrow__kind">{kind}</span>
        <span class="ap-lrow__name">{level.name}</span>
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
  }, [ctx?.context])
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
            <Section label="flowie and hives">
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
