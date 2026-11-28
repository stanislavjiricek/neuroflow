// The view for a route, in the page or inside Peek; later milestones get a placeholder that says
// what is coming and where to do it today.

import type { Route } from '../router'
import { routeInfo } from '../router'
import { Mark } from '../shell/Frame'
import { AiView } from './ai/AiView'
import { Board } from './Board'
import { Home } from './Home'
import { Inbox } from './Inbox'
import { Lab } from './lab/Lab'

import { Glia } from './knowledge/Glia'
import { Paper, Release } from './knowledge/Paper'
import { Decisions, Figures, Finance, Integrity } from './knowledge/Records'
import { Search } from './knowledge/Search'
import { Wiki } from './knowledge/Wiki'
import { Health, News } from './NewsHealth'
import { PageHead } from './parts'
import { Project } from './Project'
import { Settings } from './Settings'
import { Meeting } from './meetings/Meeting'
import { Meetings } from './meetings/Meetings'
import { Projector } from './meetings/Projector'
import { Lounge } from './team/Lounge'
import { Notifications } from './team/Notifications'
import { Team } from './team/Team'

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
    case 'inbox': return <Inbox peek={peek} />
    case 'news': return <News peek={peek} />
    case 'health': return <Health peek={peek} />
    case 'settings': return <Settings peek={peek} />
    case 'lab': return <Lab peek={peek} />

    case 'wiki': return <Wiki peek={peek} />
    case 'search': return <Search peek={peek} />
    case 'glia': return <Glia peek={peek} />
    case 'decisions': return <Decisions peek={peek} />
    case 'paper': return <Paper peek={peek} />
    case 'figures': return <Figures peek={peek} />
    case 'integrity': return <Integrity peek={peek} />
    case 'finance': return <Finance peek={peek} />
    case 'release': return <Release peek={peek} />

    case 'meetings': return <Meetings peek={peek} />
    case 'meeting': return <Meeting peek={peek} />
    case 'projector': return <Projector peek={peek} />
    case 'lounge': return <Lounge peek={peek} />
    case 'team': return <Team peek={peek} />
    case 'notifications': return <Notifications peek={peek} />
    case 'ai': return <AiView peek={peek} />
    default: return <Later name={route.name} />
  }
}
