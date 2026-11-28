// Boot: the stored look first (no flash of the wrong theme), then the app from whatever is cached,
// then the data. The context, sync state and settings load at once; the inbox's sources load when
// the browser is idle, so the first paint never waits for them.

import { render } from 'preact'
import './design/tokens.css'
import './design/base.css'
import './design/components.css'
import './design/views.css'
import { App } from './App'
import { contextId } from './api/client'
import { href, navigate, prefetchRoute, startRouter } from './router'
import { startKeys } from './shell/keys'
import { api, boardLevels } from './store/data'
import { connectEvents } from './store/events'
import { startNotifications } from './views/team/notify'
import { applyLook, applyStoredLook } from './store/settings'
import { preloadWhenIdle } from './views/lazy'

// The fonts load without blocking the first paint; the system fallbacks show until they arrive.
export const FONTS = 'https://fonts.googleapis.com/css2?family=Albert+Sans:wght@200..600&family=DM+Mono:wght@300;400;500&display=swap'
const fonts = document.createElement('link')
fonts.rel = 'stylesheet'
fonts.href = FONTS
document.head.appendChild(fonts)

// The first view's data is requested before the first render, in parallel with it.
const first = api.context().load()
prefetchRoute(`${location.pathname}${location.search}`)

applyStoredLook()
startRouter()
startKeys()

const root = document.getElementById('app')!
render(<App />, root)
performance.mark('nf-app-rendered')

void first.then(ctx => {
  // the server opens a new window at /?ctx=…: its `start` names the first view (the project, or glia)
  // (once per window: Home stays reachable at / afterwards)
  let started = false
  try {
    started = sessionStorage.getItem('nf-started') === '1'
    sessionStorage.setItem('nf-started', '1')
  } catch {
    // storage refused (a private window): open the start view every time
  }
  if (ctx?.start && ctx.start !== 'home' && location.pathname === '/' && contextId() && !started) {
    navigate(href(ctx.start === 'glia' ? '/glia' : '/project'), { replace: true })
  }
  const idle = (fn: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 200))
  idle(() => {
    for (const level of boardLevels(ctx, undefined)) void api.board(level).load()
    if (!ctx?.screen) void api.inbox().load()
    void api.home().load()
  })
})
void api.sync().load()
void api.settings().load().then(settings => settings && applyLook(settings.app))
connectEvents()
startNotifications()
// the areas' chunks, once the first view has painted and the browser is idle (views/lazy.tsx)
window.addEventListener('load', () => preloadWhenIdle())

if ('serviceWorker' in navigator && import.meta.env.PROD && !new URLSearchParams(location.search).has('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined)
  })
}
