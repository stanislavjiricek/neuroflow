// The frame: the header (the mark, where you are, the palette, capture and the sync ring) and the
// index of views on the left, drawn like the docs site's index.

import { FAVICON, ICON, PHASES, dot, num, ringArcs } from '../design/ring-geometry'
import { SYNC_WORD, SyncRing, overallSync } from '../design/rings'
import { ROUTES, href, route } from '../router'
import { api } from '../store/data'
import { inboxCount } from '../views/inbox-model'
import { Kbd, Link } from './Link'
import { captureOpen, paletteOpen } from './ui'

export function Mark({ size = 22 }: { size?: number }) {
  const R = ICON
  const [tx, ty] = dot(R, 0)
  return (
    <svg class="ap-mark" viewBox={`0 0 ${R.box} ${R.box}`} width={size} height={size} aria-hidden="true">
      <path class="ap-mark__line" d={ringArcs(R)} stroke-width={R.ringW} />
      {Array.from({ length: PHASES - 1 }, (_, i) => {
        const [x, y] = dot(R, i + 1)
        return <circle key={i} class="ap-mark__dot" cx={num(x)} cy={num(y)} r={R.dotR} />
      })}
      <circle class="ap-mark__top" cx={num(tx)} cy={num(ty)} r={R.topR} />
    </svg>
  )
}

/** The mark at header size: the favicon's drawing (a heavy ring and the bright first dot). */
export function SmallMark({ size = 22 }: { size?: number }) {
  const F = FAVICON
  return (
    <svg class="ap-mark is-small" viewBox={`0 0 ${F.box} ${F.box}`} width={size} height={size} aria-hidden="true">
      <circle class="ap-mark__ring" cx={F.cx} cy={F.cy} r={F.r} stroke-width={F.ringW} stroke-opacity={F.ringAlpha} />
      <circle class="ap-mark__top" cx={F.topCx} cy={F.topCy} r={F.topR} />
    </svg>
  )
}

export function Header() {
  const ctx = api.context().data.value
  const repos = api.sync().data.value ?? []
  const state = overallSync(repos)
  const where = ctx?.project ? ctx.project.name : ctx ? 'no project: your flowie and hives' : ''
  return (
    <header class="ap-header">
      <Link to="/" class="ap-brand" aria-label="neuroflow, Home">
        <SmallMark />
        <b>neuroflow</b>
      </Link>
      <div class="ap-where">
        <span class="ap-where__name">{where}</span>
        {ctx?.project && <span class="ap-where__phase">{ctx.project.phase}</span>}
        {ctx?.screen && <span class="ap-chip is-screen">shared screen: private items hidden</span>}
      </div>
      <div class="ap-header__tools">
        <button type="button" class="ap-search" onClick={() => (paletteOpen.value = true)} aria-keyshortcuts="Control+K">
          <span>Search or run a command</span>
          <Kbd keys="ctrl+k" />
        </button>
        <button type="button" class="ap-btn is-quiet ap-header__capture" onClick={() => (captureOpen.value = true)} aria-keyshortcuts="C">
          Capture <Kbd keys="c" />
        </button>
        <Link to="/health" class="ap-syncbtn" aria-label={`Sync: ${SYNC_WORD[state]}. Open Health`} title={`Sync: ${SYNC_WORD[state]} (G then Y)`}>
          <SyncRing repos={repos} />
          <span class="ap-syncbtn__word">{repos.length ? SYNC_WORD[state] : ''}</span>
        </Link>
      </div>
    </header>
  )
}

export function Nav() {
  const ctx = api.context().data.value
  const current = route.value.name
  const inbox = inboxCount.value
  const main = ROUTES.filter(r => !r.later && !r.hidden && !(ctx?.screen && r.private))
  const later = ROUTES.filter(r => r.later && !r.hidden)
  const item = (r: (typeof ROUTES)[number]) => (
    <li key={r.name}>
      <Link
        to={href(r.path)}
        class={`ap-nav__link${current === r.name ? ' is-current' : ''}${r.later ? ' is-later' : ''}`}
        aria-current={current === r.name ? 'page' : undefined}
        aria-keyshortcuts={r.keys.replace(' ', ' ')}
      >
        <span class="ap-nav__label">{r.label}</span>
        {r.name === 'inbox' && inbox > 0 && <span class="ap-count" aria-label={`${inbox} waiting`}>{inbox}</span>}
        <Kbd keys={r.keys} />
      </Link>
    </li>
  )
  return (
    <nav class="ap-nav" aria-label="Views">
      <ul class="ap-nav__list">{main.map(item)}</ul>
      <p class="ap-nav__section" id="ap-nav-later">Coming</p>
      <ul class="ap-nav__list is-later" aria-labelledby="ap-nav-later">{later.map(item)}</ul>
    </nav>
  )
}
