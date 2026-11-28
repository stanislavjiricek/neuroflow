// The wiki at every level: the radial graph of its pages, the page you read, and the consolidation
// review (the drafts and capture cards waiting in wiki/.pending/: accept runs /wiki --add --from-pending
// in Claude Code, skip marks the card skipped). A hive wiki never consolidates.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { levelName } from '../../api/normalize'
import { when } from '../../lib/dates'
import { href, navigate, route } from '../../router'
import { sendToClaude } from '../../shell/bridge'
import { register } from '../../shell/keys'
import { Kbd } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { api } from '../../store/data'
import { Loading, PageHead, Section } from '../parts'
import { kapi, write, type Review, type ReviewCard, type Wiki as WikiData } from './data'
import { radialGraph, resolveLink } from './model'
import { Ask, Empty, LevelTabs, Markdown, State, useLevels } from './parts'
import { WikiGraph } from './rings'
import { askAttr } from '../ai/ask-object'

export function Wiki({ peek = false }: { peek?: boolean }) {
  const levels = useLevels()
  const level = route.value.query.get('level') ?? levels[0] ?? 'project'
  const q = kapi.wiki(level)
  return (
    <div class="ap-view kn-wiki">
      <PageHead title="Wiki" sub={<>The shared knowledge of {levelName(level, api.context().data.value?.hives)}: its pages, their links, and what waits for review</>}>
        <Ask command={level === 'project' ? '/neuroflow:wiki' : level === 'flowie' ? '/neuroflow:flowie --wiki-query' : '/neuroflow:hive --wiki-query'} label="Ask the wiki in Claude Code" />
      </PageHead>
      {levels.length > 1 && <LevelTabs path="/wiki" level={level} levels={levels} label="Wiki level" />}
      <Loading q={q} what="the wiki">
        {wiki => <WikiBody key={level} wiki={wiki} level={level} peek={peek} />}
      </Loading>
      <ReviewSection level={level} />
    </div>
  )
}

function WikiBody({ wiki, level, peek }: { wiki: WikiData; level: string; peek: boolean }) {
  const graph = useMemo(() => radialGraph(wiki.pages), [wiki])
  const wanted = route.value.query.get('page')
  const selected = wanted && wiki.pages.some(p => p.path === wanted) ? wanted : null
  const listRef = useRef<HTMLUListElement>(null)
  const ctx = api.context().data.value
  const levels = useLevels()
  const open = (path: string | null) => navigate(href('/wiki', { level, page: path }), { replace: true })
  const order = graph.nodes.map(n => n.path)
  const live = useRef({ order, selected, levels })
  live.current = { order, selected, levels }

  useEffect(() => {
    if (peek) return
    const active = () => route.value.name === 'wiki' && !dialogOpen.value
    const step = (dir: 1 | -1) => () => {
      const { order: o, selected: s } = live.current
      if (!o.length) return false
      const i = s ? o.indexOf(s) : -1
      const next = o[(i + dir + o.length) % o.length]!
      open(next)
      requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-page="${CSS.escape(next)}"]`)?.focus())
      return true
    }
    return register([
      { id: 'wiki.j', keys: 'j', label: 'Next page', group: 'Knowledge', when: active, run: step(1) },
      { id: 'wiki.k', keys: 'k', label: 'Previous page', group: 'Knowledge', when: active, run: step(-1) },
      { id: 'wiki.r', keys: 'r', label: 'Reread the wiki', group: 'Knowledge', when: active, run: () => void kapi.wiki(level).load(true) },
      ...live.current.levels.slice(0, 9).map((l, i) => ({
        id: `wiki.level${i + 1}`, keys: String(i + 1), label: `Wiki: ${levelName(l, ctx?.hives)}`, group: 'Knowledge' as const, when: active,
        run: () => navigate(href('/wiki', { level: l }), { replace: true }),
      })),
    ])
  }, [level, levels.join(',')])

  if (!wiki.pages.length) {
    return <Empty>No wiki pages here yet. <span class="ap-mono">/neuroflow:wiki --schema</span> sets one up, and every ingest adds pages.</Empty>
  }
  const unresolved = Object.values(graph.unresolved).reduce((n, l) => n + l.length, 0)
  return (
    <div class="kn-wiki__grid">
      <div class="kn-wiki__map">
        <WikiGraph graph={graph} selected={selected} onPick={open} level={level} />
        <p class="ap-quiet kn-small">
          {wiki.pages.length} pages · {graph.edges.length} links{unresolved ? ` · ${unresolved} ${unresolved === 1 ? 'link names' : 'links name'} no page yet` : ''}
        </p>
        <ul class="kn-pages" ref={listRef} aria-label="Pages">
          {graph.groups.map(g => (
            <li key={g.name} class="kn-pages__group">
              <span class="ap-label">{g.name === '·' ? 'top level' : g.name}</span>
              <ul>
                {graph.nodes.filter(n => n.group === g.name).map(n => (
                  <li key={n.path}>
                    <button type="button" data-page={n.path} class={`kn-pages__item${n.path === selected ? ' is-current' : ''}`}
                      data-ask={askAttr({ kind: 'page', id: n.path, title: n.title, level })}
                      aria-current={n.path === selected ? 'true' : undefined} onClick={() => open(n.path)}>
                      <span>{n.title}</span>
                      <span class="ap-quiet kn-small">{n.degree} {n.degree === 1 ? 'link' : 'links'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        <p class="ap-legend"><Kbd keys="j" /> <Kbd keys="k" /> step through the pages</p>
      </div>
      <div class="kn-wiki__page">
        {selected ? <PageReader level={level} path={selected} pages={wiki} onOpen={open} /> : (
          <div class="ap-empty"><p>Pick a page on the ring or in the list to read it here. Its links light up on the ring.</p></div>
        )}
      </div>
    </div>
  )
}

function PageReader({ level, path, pages, onOpen }: { level: string; path: string; pages: WikiData; onOpen: (p: string) => void }) {
  const q = kapi.page(level, path)
  const meta = pages.pages.find(p => p.path === path)
  return (
    <article class="kn-reader" aria-label={meta?.title ?? path}>
      <Loading q={q} what="the page">
        {page => (
          <>
            <p class="ap-label">{path}{meta ? ` · changed ${when(meta.updated)}` : ''}</p>
            <Markdown body={page.body} onLink={target => {
              const hit = resolveLink(target, pages.pages)
              if (hit) onOpen(hit)
            }} />
          </>
        )}
      </Loading>
    </article>
  )
}

function ReviewSection({ level }: { level: string }) {
  const ctx = api.context().data.value
  if (ctx?.screen) return null
  const q = kapi.review(level)
  return (
    <Section label="Consolidation and review">
      <Loading q={q} what="the review queue">{review => <ReviewBody review={review} level={level} />}</Loading>
    </Section>
  )
}

function ReviewBody({ review, level }: { review: Review; level: string }) {
  if (!review.consolidates) return <p class="ap-quiet">{review.note}</p>
  const pending = review.cards.filter(c => c.status === 'pending')
  const done = review.cards.filter(c => c.status !== 'pending')
  return (
    <div class="kn-review">
      <dl class="ap-facts">
        <div><dt>Last consolidation</dt><dd>{review.mark ?? 'never'}</dd></div>
        <div><dt>Since then</dt><dd>{review.since ? `${review.since.decisions} decisions, ${review.since.sessions} session days` : '–'}</dd></div>
        <div><dt>Due</dt><dd>{review.due ? <State tone="warn" word={`due: ${review.due}`} /> : <State tone="ok" word="not due" />}</dd></div>
      </dl>
      <div class="kn-actions">
        {review.commands?.consolidate && <Ask command={review.commands.consolidate} label="Consolidate now in Claude Code" quiet={false} />}
        {review.commands?.draft && <Ask command={review.commands.draft} label="Draft one for later review" />}
      </div>
      {review.draft_queue && (
        <>
          <h3 class="ap-label kn-sub">Waiting for review ({pending.length})</h3>
          {pending.length === 0 ? <p class="ap-quiet">Nothing waits. Drafts from glia and capture cards land here.</p> : (
            <ul class="kn-cards">{pending.map(c => <CardRow key={c.file} card={c} level={level} />)}</ul>
          )}
          {done.length > 0 && <p class="ap-quiet kn-small">{done.length} reviewed before: {done.map(c => `${c.title} (${c.status})`).join('; ')}</p>}
        </>
      )}
    </div>
  )
}

function CardRow({ card, level }: { card: ReviewCard; level: string }) {
  const [open, setOpen] = useState(card.type === 'consolidation')
  const [busy, setBusy] = useState(false)
  const skip = async () => {
    setBusy(true)
    const ok = await write('/api/wiki/review', { file: card.file, action: 'skip' }, `Skipped: ${card.title}`)
    setBusy(false)
    if (ok) kapi.review(level).invalidate()
  }
  return (
    <li class="kn-card" data-card-file={card.file}>
      <div class="kn-card__head">
        <span class="ap-chip">{card.type}</span>
        <span class="kn-card__title">{card.title}</span>
        <span class="ap-quiet kn-small">{card.by ? `by ${card.by}` : ''}{card.captured ? ` · ${card.captured.slice(0, 10)}` : ''}</span>
      </div>
      {card.evidence && <p class="ap-quiet kn-small">Evidence: {card.evidence}</p>}
      <button type="button" class="ap-btn is-small is-quiet" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide the proposal' : 'Show the proposal'}</button>
      {open && <Markdown body={card.body} />}
      <div class="kn-actions">
        <button type="button" class="ap-btn is-small" onClick={() => void sendToClaude(`/neuroflow:wiki --add --from-pending ${card.file}`)}>
          Accept in Claude Code
        </button>
        <button type="button" class="ap-btn is-small is-quiet" disabled={busy} onClick={() => void skip()}>Skip</button>
      </div>
    </li>
  )
}
