// The view for a route, in the page or inside Peek; later milestones get a placeholder that says
// what is coming and where to do it today.

import type { Route, RouteName } from '../router'
import { routeInfo } from '../router'
import { Mark } from '../shell/Frame'
import { Board } from './Board'
import { Home } from './Home'
import { Inbox } from './Inbox'
import { lazy, routeChunk, type Loader } from './lazy'
import { Health, News } from './NewsHealth'
import { PageHead } from './parts'
import { Project } from './Project'
import { Settings } from './Settings'

type ViewProps = { peek?: boolean }

// One chunk per area (lazy.tsx): the first paint carries only the shell and the core views.
const AI: Loader = () => import('./ai/AiView')
const LAB: Loader = () => import('./lab/Lab')
const KNOWLEDGE: Loader = () => import('./knowledge/views')
const MEETINGS: Loader = () => import('./meetings/views')
const TEAM: Loader = () => import('./team/views')
const LIVE: Loader = () => import('./live/views')

/** Until its chunk is there (a few milliseconds, usually never seen): an empty, busy view. Never the view's
 *  heading: a heading says the view is ready, and its keys would not be registered yet. */
function placeholder(name: RouteName) {
  return function AreaLoading() {
    return <div class="ap-view" aria-busy="true" aria-label={`Opening ${routeInfo(name).label}`} />
  }
}

const AREA: Partial<Record<RouteName, [Loader, string]>> = {
  ai: [AI, 'AiView'],
  lab: [LAB, 'Lab'],
  wiki: [KNOWLEDGE, 'Wiki'],
  search: [KNOWLEDGE, 'Search'],
  glia: [KNOWLEDGE, 'Glia'],
  decisions: [KNOWLEDGE, 'Decisions'],
  paper: [KNOWLEDGE, 'Paper'],
  figures: [KNOWLEDGE, 'Figures'],
  integrity: [KNOWLEDGE, 'Integrity'],
  finance: [KNOWLEDGE, 'Finance'],
  release: [KNOWLEDGE, 'Release'],
  meetings: [MEETINGS, 'Meetings'],
  meeting: [MEETINGS, 'Meeting'],
  projector: [MEETINGS, 'Projector'],
  lounge: [TEAM, 'Lounge'],
  team: [TEAM, 'Team'],
  live: [LIVE, 'Live'],
}

const AREA_VIEWS = new Map(Object.entries(AREA).map(([name, [loader, exported]]) => {
  routeChunk(name, loader)
  return [name, lazy<ViewProps>(loader, exported, placeholder(name as RouteName))]
}))

const TODAY: Record<string, string> = {
  meetings: '/neuroflow:meeting',
  wiki: '/neuroflow:wiki',
  search: '/neuroflow:search',
  glia: '/neuroflow:glia',
  lab: '/neuroflow:experiment',
}

function Later({ name }: { name: Route['name'] }) {
  const info = routeInfo(name)
  return (
    <div class="ap-view ap-later">
      <PageHead title={info.label} />
      <div class="ap-later__body">
        <Mark size={72} />
        <div>
          <p class="ap-later__what">{info.later}</p>
          <p class="ap-quiet">Coming in this release. Until then, <span class="ap-mono">{TODAY[name]}</span> in Claude Code does it.</p>
        </div>
      </div>
    </div>
  )
}

export function ViewFor({ route, peek = false }: { route: Route; peek?: boolean }) {
  switch (route.name) {
    case 'home': return <Home peek={peek} />
    case 'project': return <Project peek={peek} />
    case 'board': return <Board peek={peek} />
    case 'notifications': return <Inbox peek={peek} />
    case 'news': return <News peek={peek} />
    case 'health': return <Health peek={peek} />
    case 'settings': return <Settings peek={peek} />
    default: {
      const View = AREA_VIEWS.get(route.name)
      return View ? <View peek={peek} /> : <Later name={route.name} />
    }
  }
}
