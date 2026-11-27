// Boot: the stored look first (no flash of the wrong theme), then the app from whatever is cached,
// then the data. The context, sync state and settings load at once; the inbox's sources load when
// the browser is idle, so the first paint never waits for them.

import { render } from 'preact'
import './design/tokens.css'
import './design/base.css'
import './design/components.css'
import './design/views.css'
import { App } from './App'
import { startRouter } from './router'
import { startKeys } from './shell/keys'
import { api, boardLevels } from './store/data'
import { connectEvents } from './store/events'
import { applyLook, applyStoredLook } from './store/settings'

// The fonts load without blocking the first paint; the system fallbacks show until they arrive.
export const FONTS = 'https://fonts.googleapis.com/css2?family=Albert+Sans:wght@200..600&family=DM+Mono:wght@300;400;500&display=swap'
const fonts = document.createElement('link')
fonts.rel = 'stylesheet'
fonts.href = FONTS
document.head.appendChild(fonts)

applyStoredLook()
startRouter()
startKeys()

const root = document.getElementById('app')!
render(<App />, root)
performance.mark('nf-app-rendered')

void api.context().load().then(ctx => {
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

if ('serviceWorker' in navigator && import.meta.env.PROD && !new URLSearchParams(location.search).has('nosw')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined)
  })
}
