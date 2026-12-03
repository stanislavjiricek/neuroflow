// Board: one board per level (project, flowie, each hive, the card's other repositories) with the
// columns of tasks.py. Cards move by drag and drop or by Shift+H / Shift+L, and h/j/k/l move the
// focus as in the mod. ◆ marks a card of this project on another level, ⬡ a team task on the flowie
// board with its team column. Filters and "group by" narrow and split the board.

import { useEffect, useRef, useState } from 'preact/hooks'
import type { Board as BoardData, Card, Context } from '../api/types'
import { columnsOf, levelName } from '../api/normalize'
import { Glyph } from '../design/Glyph'
import { todayIso } from '../lib/dates'
import { VirtualList } from '../lib/VirtualList'
import { href, navigate, route } from '../router'
import { register } from '../shell/keys'
import { AgentChip } from './ai/parts'
import { askAttr } from './ai/ask-object'
import { Kbd, Link } from '../shell/Link'
import { dialogOpen, openPeek } from '../shell/ui'
import { api, boardLevels } from '../store/data'
import { moveCard, openTask } from '../store/tasks'
import {
  archivesIn, dueForArchive, filterCards, groupKey, groups, moveFocus, neighbourColumn, shownColumns,
  type BoardFilter, type GroupBy,
} from './board-model'
import { HiveScope } from './HiveScope'
import { Due, LevelLabel, Loading, PageHead } from './parts'

function CardView({ card, level, ctx, board, today, focused, onFocus }: {
  card: Card; level: string; ctx: Context | undefined; board: BoardData; today: string; focused: boolean; onFocus: () => void
}) {
  const thisProject = level !== 'project' && ctx?.project?.card && card.project === ctx.project.card
  const pointer = card.pointer
  const archive = archivesIn(card, board, today)
  const open = () => (openTask.value = { level, slug: card.slug })
  return (
    <button
      type="button"
      class={`ap-card${focused ? ' is-focused' : ''}${card.slug.startsWith('new-') ? ' is-pending' : ''}`}
      data-card={card.slug}
      data-column={card.column}
      data-ask={card.slug.startsWith('new-') ? undefined : askAttr({ kind: 'task', id: card.slug, title: card.title, level, project: card.project })}
      draggable
      tabIndex={focused ? 0 : -1}
      onFocus={onFocus}
      onMouseDown={e => { if (e.shiftKey) e.preventDefault() }}
      onClick={e => {
        if (e.shiftKey) openPeek(href('/board', { level, task: card.slug }), e.currentTarget as HTMLElement)
        else open()
      }}
      onDragStart={e => {
        e.dataTransfer?.setData('text/x-nf-task', card.slug)
        e.dataTransfer?.setData('text/plain', card.title)
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <span class="ap-card__title">{card.title}</span>
      <span class="ap-card__meta">
        {thisProject && <span class="ap-card__mark" title="A card of this project"><Glyph name="card" /> this project</span>}
        {pointer && (
          <span class={`ap-card__team is-${pointer.state}`} title={`Team task in ${pointer.hive}`}>
            <Glyph name="team" /> {pointer.state === 'ok' ? `team: ${pointer.column ?? card.team_state ?? card.column}` : pointer.state === 'closed' ? 'team: done' : `team task ${pointer.state}`}
          </span>
        )}
        {card.due && <Due date={card.due} today={today} withWord />}
        {card.owner && <span class="ap-card__owner">@{card.owner}</span>}
        {card.owner === 'agent' && level === 'project' && <AgentChip slug={card.slug} />}
        {card.meeting_item && card.column === 'meeting' && <span class={`ap-chip is-${card.meeting_item}`}>{card.meeting_item}</span>}
        {(card.tags ?? []).map(t => <span key={t} class="ap-card__tag">#{t}</span>)}
        {archive !== null && archive <= 14 && <span class="ap-card__archive">{archive <= 0 ? 'archives on the next sweep' : `archives in ${archive} d`}</span>}
      </span>
    </button>
  )
}

function Column({ id, label, cards, level, ctx, board, today, focus, setFocus }: {
  id: string; label: string; cards: Card[]; level: string; ctx: Context | undefined; board: BoardData; today: string
  focus: string | null; setFocus: (slug: string) => void
}) {
  const [over, setOver] = useState(false)
  const archiveCount = id === 'done' ? dueForArchive(board, today).size : 0
  return (
    <section
      class={`ap-col${over ? ' is-over' : ''}`}
      aria-label={`${label}, ${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`}
      data-col={id}
      onDragOver={e => {
        if (e.dataTransfer?.types.includes('text/x-nf-task')) {
          e.preventDefault()
          if (!over) setOver(true)
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={e => {
        e.preventDefault()
        setOver(false)
        const slug = e.dataTransfer?.getData('text/x-nf-task')
        if (slug) void moveCard(level, slug, id)
      }}
    >
      <header class="ap-col__head">
        <h3 class="ap-label">{label}</h3>
        <span class="ap-num">{cards.length}</span>
      </header>
      {archiveCount > 0 && <p class="ap-col__note">{archiveCount} older than {board.archive_after_days ?? 90} days: the next /neuroflow:tasks --archive moves them</p>}
      <VirtualList
        class="ap-col__cards"
        items={cards}
        rowHeight={92}
        height={640}
        keyOf={c => c.slug}
        label={label}
        render={c => <CardView card={c} level={level} ctx={ctx} board={board} today={today} focused={focus === c.slug} onFocus={() => setFocus(c.slug)} />}
      />
      {cards.length === 0 && <p class="ap-col__empty">Drop a card here</p>}
    </section>
  )
}

const NO_FILTER: BoardFilter = { text: '', owner: '', tag: '', project: '' }

export function Board({ peek = false }: { peek?: boolean }) {
  const ctx = api.context().data.value
  const project = api.project().data.value
  const levels = boardLevels(ctx, project)
  const query = route.value.query
  const level = query.get('level') ?? levels[0] ?? 'project'
  const q = api.board(level)
  const [filter, setFilter] = useState<BoardFilter>({ ...NO_FILTER, project: query.get('project') ?? '' })
  const [groupBy, setGroupBy] = useState<GroupBy>('none')
  const [showArchive, setShowArchive] = useState(false)
  const [focus, setFocus] = useState<string | null>(null)
  const today = todayIso()

  useEffect(() => {
    void q.load()
  }, [level])
  useEffect(() => {
    if (ctx?.project) void api.project().load()
  }, [ctx?.project?.card])
  useEffect(() => {
    const task = query.get('task')
    if (task && peek) openTask.value = { level, slug: task }
  }, [])

  const board = q.data.value
  const columns = board ? shownColumns(board, showArchive) : []
  const visible = board ? filterCards(board.cards, filter, ctx?.handle ?? '') : []
  const byColumn = (col: string) => visible.filter(c => c.column === col)
  const grid = columns.map(byColumn).map(list => list.map(c => c.slug))

  // The keys read the board as it is now (a ref), so keys pressed faster than a render still land.
  const live = useRef({ grid, columns, board, level, focus })
  live.current = { grid, columns, board, level, focus }

  useEffect(() => {
    if (peek) return
    const active = () => !dialogOpen.value && route.value.name === 'board'
    const focused = () => (document.activeElement as HTMLElement | null)?.dataset?.['card'] ?? live.current.focus
    const focusCard = (slug: string) => {
      setFocus(slug)
      document.querySelector<HTMLElement>(`[data-card="${CSS.escape(slug)}"]`)?.focus()
    }
    const step = (key: 'h' | 'j' | 'k' | 'l') => () => {
      const { grid: g } = live.current
      const current = focused()
      const col = current ? g.findIndex(list => list.includes(current)) : -1
      const next = col < 0
        ? { col: Math.max(0, g.findIndex(list => list.length)), row: 0 }
        : moveFocus(g, { col, row: g[col]!.indexOf(current!) }, key)
      const slug = g[next.col]?.[next.row]
      if (slug) focusCard(slug)
    }
    const shift = (dir: 1 | -1) => () => {
      const { board: b, columns: cols, level: lvl } = live.current
      const card = b?.cards.find(c => c.slug === focused())
      if (!card) return false
      const to = neighbourColumn(cols, card.column, dir)
      if (to) {
        void moveCard(lvl, card.slug, to)
        requestAnimationFrame(() => focusCard(card.slug))
      }
      return true
    }
    return register([
      { id: 'board.h', keys: 'h', label: 'Previous column', group: 'Board', when: active, run: step('h') },
      { id: 'board.j', keys: 'j', label: 'Next card', group: 'Board', when: active, run: step('j') },
      { id: 'board.k', keys: 'k', label: 'Previous card', group: 'Board', when: active, run: step('k') },
      { id: 'board.l', keys: 'l', label: 'Next column', group: 'Board', when: active, run: step('l') },
      { id: 'board.H', keys: 'shift+h', label: 'Move the card one column left', group: 'Board', when: active, run: shift(-1) },
      { id: 'board.L', keys: 'shift+l', label: 'Move the card one column right', group: 'Board', when: active, run: shift(1) },
      { id: 'board.filter', keys: 'f', label: 'Filter the board', group: 'Board', when: active, run: () => document.getElementById('ap-board-filter')?.focus() },
      { id: 'board.r', keys: 'r', label: 'Reread the board', group: 'Board', when: active, run: () => void api.board(live.current.level).load(true) },
      ...levels.slice(0, 9).map((l, i) => ({
        id: `board.level${i + 1}`, keys: String(i + 1), label: `Board: ${levelName(l, ctx?.hives)}`, group: 'Board' as const, when: active,
        run: () => navigate(href('/board', { level: l }), { replace: true }),
      })),
    ])
  }, [levels.join(',')])

  const owners = board ? [...new Set(board.cards.map(c => c.owner).filter((o): o is string => !!o))].sort() : []
  const tags = board ? [...new Set(board.cards.flatMap(c => c.tags ?? []))].sort() : []
  const archived = board?.cards.filter(c => columnsOf(board).find(col => col.id === c.column)?.archive).length ?? 0
  const lanes = groups(visible, groupBy)

  return (
    <div class="ap-view ap-board">
      <PageHead title="Board" sub={`${levelName(level, ctx?.hives)} · ${visible.filter(c => !['done', 'archive'].includes(c.column)).length} open`} />
      <nav class="ap-tabs" aria-label="Board level">
        {levels.map((l, i) => (
          <Link key={l} to={href('/board', { level: l })} class={`ap-tab${l === level ? ' is-current' : ''}`} aria-current={l === level ? 'page' : undefined} peek={false}>
            <LevelLabel level={l} /> <Kbd keys={String(i + 1)} />
          </Link>
        ))}
        <HiveScope compact />
      </nav>
      <div class="ap-toolbar" role="group" aria-label="Filters">
        <label class="ap-field">
          <span class="ap-label">Filter <Kbd keys="f" /></span>
          <input id="ap-board-filter" type="search" value={filter.text} placeholder="title, slug or tag"
            onInput={e => setFilter({ ...filter, text: (e.currentTarget as HTMLInputElement).value })}
            onKeyDown={e => { if (e.key === 'Escape' || e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur() }} />
        </label>
        <label class="ap-field">
          <span class="ap-label">Owner</span>
          <select value={filter.owner} onChange={e => setFilter({ ...filter, owner: (e.currentTarget as HTMLSelectElement).value })}>
            <option value="">anyone</option>
            <option value="@me">me (@{ctx?.handle})</option>
            <option value="@none">no owner</option>
            {owners.map(o => <option key={o} value={o}>@{o}</option>)}
          </select>
        </label>
        <label class="ap-field">
          <span class="ap-label">Tag</span>
          <select value={filter.tag} onChange={e => setFilter({ ...filter, tag: (e.currentTarget as HTMLSelectElement).value })}>
            <option value="">any tag</option>
            {tags.map(t => <option key={t} value={t}>#{t}</option>)}
          </select>
        </label>
        <label class="ap-field">
          <span class="ap-label">Group by</span>
          <select value={groupBy} onChange={e => setGroupBy((e.currentTarget as HTMLSelectElement).value as GroupBy)}>
            <option value="none">nothing</option>
            <option value="owner">owner</option>
            <option value="project">project</option>
            <option value="phase">phase</option>
          </select>
        </label>
        {filter.project && <button type="button" class="ap-chip is-button" onClick={() => setFilter({ ...filter, project: '' })}>project {filter.project} ×</button>}
        <label class="ap-check">
          <input type="checkbox" checked={showArchive} onChange={e => setShowArchive((e.currentTarget as HTMLInputElement).checked)} />
          <span>Show archive ({archived})</span>
        </label>
      </div>
      <Loading q={q} what={`the ${levelName(level, ctx?.hives)} board`}>
        {data => (
          <div class="ap-lanes">
            {lanes.map(lane => (
              <div key={lane || 'all'} class="ap-lane">
                {lane && <h2 class="ap-lane__head">{lane}</h2>}
                <div class="ap-cols" style={{ '--ap-cols': String(columns.length) }}>
                  {columns.map(col => {
                    const spec = columnsOf(data).find(c => c.id === col)
                    return (
                      <Column key={col} id={col} label={spec?.label ?? col} level={level} ctx={ctx} board={data} today={today}
                        cards={byColumn(col).filter(c => !lane || groupKey(c, groupBy) === lane)}
                        focus={focus ?? grid.find(g => g.length)?.[0] ?? null} setFocus={setFocus} />
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </Loading>
      <p class="ap-legend"><Kbd keys="h" /><Kbd keys="j" /><Kbd keys="k" /><Kbd keys="l" /> move · <Kbd keys="shift+h" /><Kbd keys="shift+l" /> move the card · <Kbd keys="enter" /> open · <Glyph name="card" /> this project · <Glyph name="team" /> team task</p>
    </div>
  )
}
