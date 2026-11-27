// The router: the URL is the state. A route is a path plus its query (?level=, ?phase=); a shared
// screen keeps ?screen=1 on every link. Each route names the data it reads, so a link can prefetch
// it on hover or focus and the view paints from the cache.

import { signal } from '@preact/signals'
import { api } from './store/data'
import { prefetch } from './store/query'
import { meetingsApi } from './views/meetings/data'

export type RouteName =
  | 'home' | 'project' | 'board' | 'inbox' | 'news' | 'health' | 'settings'
  | 'meetings' | 'wiki' | 'search' | 'glia' | 'lounge' | 'lab'
  | 'meeting' | 'projector'

export interface RouteInfo {
  name: RouteName
  path: string
  label: string
  /** the navigation key sequence, shown beside the link */
  keys: string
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
  { name: 'inbox', path: '/inbox', label: 'Inbox', keys: 'g i', private: true, data: () => [api.inbox().url, api.settings().url] },
  { name: 'meetings', path: '/meetings', label: 'Meetings', keys: 'g m', data: () => [meetingsApi.all().url, meetingsApi.presence().url] },
  { name: 'meeting', path: '/meetings/view', label: 'Meeting', keys: '', hidden: true, data: q => meetingData(q) },
  { name: 'projector', path: '/meetings/projector', label: 'Projector', keys: '', hidden: true, data: q => meetingData(q) },
  { name: 'wiki', path: '/wiki', label: 'Wiki', keys: 'g w', later: 'The wiki with its radial graph and consolidation review' },
  { name: 'search', path: '/search', label: 'Search', keys: 'g /', later: 'Search across every level, through the recall index' },
  { name: 'glia', path: '/glia', label: 'glia', keys: 'g a', later: 'The glia view with its 24-hour dial' },
  { name: 'lounge', path: '/lounge', label: 'Lounge', keys: 'g l', later: 'The team lounge and the git-log feed' },
  { name: 'lab', path: '/lab', label: 'Lab ops', keys: 'g o', later: 'Run mode, bookings and the participant slot planner' },
  { name: 'news', path: '/news', label: 'News', keys: 'g n', data: () => [api.news().url] },
  { name: 'health', path: '/health', label: 'Health', keys: 'g y', data: () => [api.sync().url, api.glia().url] },
  { name: 'settings', path: '/settings', label: 'Settings', keys: 'g s', data: () => [api.settings().url] },
]

export interface Route {
  name: RouteName
  query: URLSearchParams
}

export function routeFor(pathname: string, search: string): Route {
  const found = ROUTES.find(r => r.path === pathname.replace(/\/+$/, '') || (r.path === '/' && pathname === '/'))
  return { name: found?.name ?? 'home', query: new URLSearchParams(search) }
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
}

export function startRouter(): void {
  window.addEventListener('popstate', () => {
    route.value = routeFor(location.pathname, location.search)
    const scroll = (history.state as { scroll?: number } | null)?.scroll
    if (typeof scroll === 'number') requestAnimationFrame(() => window.scrollTo(0, scroll))
  })
}
