// Search across levels through the recall index (recall.py, behind GET /api/search). The field paints
// every key at once: while the answer for the new text is on its way, the last answer's hits that still
// match stay on screen, marked; the index itself answers in tens of milliseconds.

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { levelName } from '../../api/normalize'
import { href, navigate, route } from '../../router'
import { Kbd } from '../../shell/Link'
import { api } from '../../store/data'
import { LevelLabel, PageHead } from '../parts'
import { kapi, type Hit, type SearchResult } from './data'
import { hitLevel, marks, stillMatching, wikiPathOf } from './model'
import { Ask, State } from './parts'

const SCOPE_WORD: Record<string, string> = {
  all: 'Everything: this project, your flowie, your hives',
  project: 'This project',
  hive: 'Your hives (never your flowie)',
  flowie: 'Your flowie',
}

function Marked({ text, q }: { text: string; q: string }) {
  return <>{marks(text, q).map((m, i) => (m.hit ? <mark key={i}>{m.text}</mark> : <span key={i}>{m.text}</span>))}</>
}

export function Search(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const scopes = ctx?.screen ? ['project', 'hive'] : ctx?.project ? ['project', 'all', 'hive', 'flowie'] : ['all', 'hive', 'flowie']
  const initial = route.value.query.get('q') ?? ''
  const [text, setText] = useState(initial)
  const [scope, setScope] = useState(route.value.query.get('scope') ?? scopes[0]!)
  const [last, setLast] = useState<SearchResult | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const trimmed = text.trim()
  const q = trimmed ? kapi.search(trimmed, scopes.includes(scope) ? scope : scopes[0]!) : null

  // focused as the view is drawn, not after the next frame: an Esc pressed at once then always finds it focused,
  // and a later focus never takes keys meant for the app (g and a letter)
  useLayoutEffect(() => {
    input.current?.focus()
  }, [])
  useEffect(() => {
    if (!q) return
    void q.load().then(result => {
      if (result) setLast(result)
    })
    // the URL follows the field without a navigation, so Back leaves the search
    const url = href('/search', { q: trimmed || null, scope })
    history.replaceState(history.state, '', url)
  }, [q?.url])

  const answer = q?.data.value
  const hits: Hit[] = answer ? answer.hits : last ? stillMatching(last.hits, trimmed) : []
  const waiting = !!q && !answer && !q.error.value
  const groups = [...new Set(hits.map(hitLevel))]

  const open = (hit: Hit) => {
    const page = wikiPathOf(hit)
    if (page) navigate(href('/wiki', { level: hitLevel(hit), page }))
  }

  return (
    <div class="ap-view kn-search">
      <PageHead title="Search" sub="Your neuroflow memory through the recall index: decisions, wiki pages, tasks, meetings and notes" />
      <div class="ap-toolbar kn-search__bar" role="search">
        <label class="ap-field kn-search__field">
          <span class="ap-label">Search for</span>
          <input ref={input} type="search" value={text} placeholder="ICA, filter choice, sample size…" autocomplete="off"
            aria-describedby="kn-search-state"
            onInput={e => setText((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && hits[0]) open(hits[0])
              if (e.key === 'Escape') (e.currentTarget as HTMLInputElement).blur()
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                document.querySelector<HTMLElement>('.kn-hit button, .kn-hit [tabindex]')?.focus()
              }
            }} />
        </label>
        <label class="ap-field">
          <span class="ap-label">Where</span>
          <select value={scope} onChange={e => setScope((e.currentTarget as HTMLSelectElement).value)}>
            {scopes.map(s => <option key={s} value={s}>{SCOPE_WORD[s]}</option>)}
          </select>
        </label>
      </div>
      <p id="kn-search-state" class="ap-quiet kn-small" aria-live="polite">
        {!trimmed ? 'Type to search: results come as you type.'
          : q?.error.value ? <State tone="warn" word={`search failed: ${q.error.value}`} />
            : waiting ? `searching for “${trimmed}”…${hits.length ? ` (${hits.length} earlier ${hits.length === 1 ? 'hit still matches' : 'hits still match'})` : ''}`
              : `${hits.length} ${hits.length === 1 ? 'hit' : 'hits'} in ${answer?.ms ?? 0} ms`}
      </p>
      {trimmed && !waiting && answer && hits.length === 0 && (
        <div class="ap-empty">
          <p>Nothing in the index matches. The index holds neuroflow memory only, never raw data, reviews or your wellbeing notes.</p>
          <Ask command={`/neuroflow:search memory ${trimmed}`} label="Search in Claude Code instead" />
        </div>
      )}
      <div class={`kn-hits${waiting ? ' is-stale' : ''}`}>
        {groups.map(g => (
          <section key={g} aria-label={levelName(g, ctx?.hives)}>
            <h2 class="ap-label"><LevelLabel level={g} /></h2>
            <ol class="kn-hitlist">
              {hits.filter(h => hitLevel(h) === g).map(h => {
                const page = wikiPathOf(h)
                const body = (
                  <>
                    <span class="kn-hit__head"><Marked text={h.heading || h.path} q={trimmed} /></span>
                    <span class="kn-hit__snippet"><Marked text={h.snippet} q={trimmed} /></span>
                    <span class="kn-hit__meta ap-mono">{h.path}:{h.line} · score {h.score.toFixed(2)}{h.tier === 'local' ? ' · this machine only' : ''}</span>
                  </>
                )
                return (
                  <li key={`${h.path}:${h.line}`} class="kn-hit">
                    {page ? <button type="button" class="kn-hit__open" onClick={() => open(h)}>{body}</button> : <div class="kn-hit__open" tabIndex={0}>{body}</div>}
                  </li>
                )
              })}
            </ol>
          </section>
        ))}
      </div>
      <p class="ap-legend"><Kbd keys="enter" /> opens the first hit · <Kbd keys="escape" /> leaves the field for the other keys · a wiki hit opens in the wiki; read anything else in Claude Code</p>
    </div>
  )
}
