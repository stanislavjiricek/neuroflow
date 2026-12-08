// The router: the URL is the state. A route is a path plus its query (?level=, ?phase=); a shared
// screen keeps ?screen=1 on every link. Each route names the data it reads, so a link can prefetch
// it on hover or focus and the view paints from the cache.

import { signal } from '@preact/signals'
import { AI } from './api/ai'
import { api } from './store/data'
import { prefetch } from './store/query'
import { preloadRoute } from './views/lazy'
import { kapi } from './views/knowledge/data'
import { meetingsApi } from './views/meetings/data'
import { teamRouteData } from './views/team/api'

export type RouteName =
  | 'home' | 'project' | 'board' | 'news' | 'health' | 'settings'
  | 'meetings' | 'wiki' | 'search' | 'glia' | 'lounge' | 'lab'
  | 'decisions' | 'paper' | 'figures' | 'integrity' | 'finance' | 'release'
  | 'meeting' | 'projector'
  | 'team' | 'notifications'
  | 'ai'
  | 'live'

export interface RouteInfo {
  name: RouteName
  path: string
  label: string
  /** the navigation key sequence, shown beside the link */
  keys: string
  /** earlier paths of this view (a bookmark of /inbox): they open it, and the address bar shows `path` */
  aliases?: string[]
  /** earlier key sequences of this view: they still work, unlisted */
  oldKeys?: string[]
  /** later milestones: a placeholder until they ship */
  later?: string
  /** hidden on a shared screen */
  private?: boolean
  /** a page under another view (one meeting): not in the index or the palette */
  hidden?: boolean
  data?: (query: URLSearchParams) => string[]
}

function meetingData(q: URLSearchParams): string[] {
  const level = q.get('level')
  const file = q.get('file')
  return level && file ? [meetingsApi.detail(level, file).url, meetingsApi.live(level, file).url] : []
}

export const ROUTES: RouteInfo[] = [
  { name: 'home', path: '/', label: 'Home', keys: 'g h', data: () => [api.home().url] },
  { name: 'project', path: '/project', label: 'Project', keys: 'g p', data: q => [api.project().url, ...(q.get('phase') ? [api.reasoning(q.get('phase')!).url] : [])] },
  { name: 'board', path: '/board', label: 'Board', keys: 'g b', data: q => [api.board(q.get('level') ?? 'project').url] },
  // What waits for the person (assignments not yet triaged, mentions, jobs, conflicts, questions) and what this window
  // noticed: one page. It was the Inbox (/inbox, G I) and the bell's page (G !); both still lead here.
  { name: 'notifications', path: '/notifications', aliases: ['/inbox'], label: 'Notifications', keys: 'g i', oldKeys: ['g !'], private: true, data: () => [api.inbox().url, api.settings().url] },
  { name: 'ai', path: '/ai', label: 'Claude', keys: 'g q', private: true, data: () => [AI.threads, AI.agent] },
  // neuroflow live: record yourself, a lecture or a call and watch the transcript arrive (app_area_audio.py)
  { name: 'live', path: '/live', label: 'Live', keys: 'g v', private: true, data: () => ['/api/audio/check'] },
  { name: 'meetings', path: '/meetings', label: 'Meetings', keys: 'g m', data: () => [meetingsApi.all().url, meetingsApi.presence().url] },
  { name: 'meeting', path: '/meetings/view', label: 'Meeting', keys: '', hidden: true, data: q => meetingData(q) },
  { name: 'projector', path: '/meetings/projector', label: 'Projector', keys: '', hidden: true, data: q => meetingData(q) },
  { name: 'wiki', path: '/wiki', label: 'Wiki', keys: 'g w', data: q => [kapi.wiki(q.get('level') ?? (api.context().data.value?.project ? 'project' : 'flowie')).url] },
  { name: 'search', path: '/search', label: 'Search', keys: 'g /' },
  { name: 'glia', path: '/glia', label: 'glia', keys: 'g a', data: () => [kapi.glia().url, kapi.gliaDay().url] },
  { name: 'decisions', path: '/decisions', label: 'Decisions', keys: 'g d', data: () => [kapi.decisions().url] },
  { name: 'paper', path: '/paper', label: 'Paper', keys: 'g t', data: () => [kapi.paper().url] },
  { name: 'figures', path: '/figures', label: 'Figures', keys: 'g f', data: () => [kapi.figures().url] },
  { name: 'integrity', path: '/integrity', label: 'Integrity', keys: 'g e', data: () => [kapi.integrity().url] },
  { name: 'finance', path: '/finance', label: 'Finance', keys: 'g c', private: true, data: () => [kapi.finance().url] },
  { name: 'release', path: '/release', label: 'Release', keys: 'g r', data: () => [kapi.release().url, kapi.optins().url] },
  { name: 'lounge', path: '/lounge', label: 'Lounge', keys: 'g l', data: q => teamRouteData('lounge', q) },
  { name: 'team', path: '/team', label: 'Team', keys: 'g u', data: q => teamRouteData('team', q) },
  { name: 'lab', path: '/lab', label: 'Lab ops', keys: 'g o', data: q => ['/api/lab', ...(q.get('run') ? [`/api/lab/run?id=${encodeURIComponent(q.get('run')!)}`] : [])] },
  { name: 'news', path: '/news', label: 'News', keys: 'g n', data: () => [api.news().url] },
  { name: 'health', path: '/health', label: 'Health', keys: 'g y', data: () => [api.sync().url, api.glia().url] },
  { name: 'settings', path: '/settings', label: 'Settings', keys: 'g s', data: () => [api.settings().url] },
]

export interface Route {
  name: RouteName
  query: URLSearchParams
}

export function routeFor(pathname: string, search: string): Route {
  const path = pathname.replace(/\/+$/, '')
  const found = ROUTES.find(r => r.path === path || r.aliases?.includes(path) || (r.path === '/' && pathname === '/'))
  return { name: found?.name ?? 'home', query: new URLSearchParams(search) }
}

/** The path a view has now, for an earlier one (`/inbox` → `/notifications`); any other path as it is. */
export function canonicalPath(pathname: string): string {
  const path = pathname.replace(/\/+$/, '')
  return ROUTES.find(r => r.aliases?.includes(path))?.path ?? pathname
}

export const route = signal<Route>(routeFor(location.pathname, location.search))

/** A URL inside the app, keeping ?screen=1 on a shared screen and the window's ?ctx= context. */
export function href(path: string, params: Record<string, string | null | undefined> = {}): string {
  const [base, existing] = path.split('?')
  const query = new URLSearchParams(existing)
  for (const [k, v] of Object.entries(params)) if (v) query.set(k, v)
  const here = new URLSearchParams(location.search)
  if (here.get('screen') === '1') query.set('screen', '1')
  const ctx = here.get('ctx')
  if (ctx && !query.has('ctx')) query.set('ctx', ctx)
  const qs = query.toString()
  return qs ? `${base}?${qs}` : base!
}

export function routeInfo(name: RouteName): RouteInfo {
  return ROUTES.find(r => r.name === name)!
}

export function navigate(to: string, options: { replace?: boolean } = {}): void {
  const url = new URL(to, location.origin)
  url.pathname = canonicalPath(url.pathname)
  const target = `${url.pathname}${url.search}`
  if (target === `${location.pathname}${location.search}`) return
  const scrolls = { ...(history.state as { scroll?: number } | null), scroll: window.scrollY }
  history.replaceState(scrolls, '')
  if (options.replace) history.replaceState({}, '', target)
  else history.pushState({}, '', target)
  route.value = routeFor(url.pathname, url.search)
  if (!options.replace) window.scrollTo(0, 0)
}

export function prefetchRoute(to: string): void {
  const url = new URL(to, location.origin)
  const r = routeFor(url.pathname, url.search)
  const info = routeInfo(r.name)
  prefetch(info.data?.(r.query) ?? [])
  preloadRoute(r.name) // the view's chunk, when it is an area's (views/lazy.tsx)
}

export function startRouter(): void {
  // an earlier path (a bookmark of /inbox) opens its view under the path it has now
  const canonical = canonicalPath(location.pathname)
  if (canonical !== location.pathname) history.replaceState(history.state, '', `${canonical}${location.search}${location.hash}`)
  window.addEventListener('popstate', () => {
    route.value = routeFor(location.pathname, location.search)
    const scroll = (history.state as { scroll?: number } | null)?.scroll
    if (typeof scroll === 'number') requestAnimationFrame(() => window.scrollTo(0, scroll))
  })
}
