// The app: frame, the current view, and the overlays. The global keys live here; each view registers
// its own while it is open.

import { useEffect } from 'preact/hooks'
import { ROUTES, href, navigate, route } from './router'
import { Header, Nav } from './shell/Frame'
import { isTyping, register } from './shell/keys'
import { Palette } from './shell/Palette'
import { QuickCapture } from './shell/QuickCapture'
import { Peek, Shortcuts, Toasts } from './shell/Overlays'
import { captureOpen, dialogOpen, paletteOpen, shortcutsOpen } from './shell/ui'
import { sendToClaude } from './shell/bridge'
import { api } from './store/data'
import { appSettings, saveApp } from './store/settings'
import { syncNow } from './store/syncnow'
import { runLatestAction } from './store/toasts'
import { PushDialog } from './views/PushDialog'
import { TaskDrawer } from './views/TaskDrawer'
import { AiLayer } from './views/ai/parts'
import { LiveOrb } from './views/live/parts'
import { ViewFor } from './views/ViewFor'
import { MeetingCountdown } from './views/meetings/Countdown'

export function globalBindings() {
  const free = () => !dialogOpen.value
  return [
    { id: 'palette', keys: 'ctrl+k', label: 'Search or run a command', group: 'Everywhere' as const, run: () => { paletteOpen.value = !paletteOpen.value } },
    { id: 'capture', keys: 'c', label: 'Capture a task', group: 'Everywhere' as const, when: free, run: () => { captureOpen.value = true } },
    { id: 'keys', keys: '?', label: 'Show these shortcuts', group: 'Everywhere' as const, when: free, run: () => { shortcutsOpen.value = true } },
    { id: 'undo', keys: 'ctrl+z', label: 'Undo the last change', group: 'Everywhere' as const, when: () => !isTyping(document.activeElement), run: () => runLatestAction('Undo') },
    {
      id: 'theme', keys: 'shift+t', label: 'Switch light and dark', group: 'Everywhere' as const, when: free,
      run: () => {
        const scheme = document.documentElement.getAttribute('data-theme') ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
        void saveApp({ theme: scheme === 'dark' ? 'light' : 'dark' })
      },
    },
    { id: 'sync', keys: 'shift+s', label: 'Sync everything now: pull, and send what waits', group: 'Everywhere' as const, when: free, run: () => void syncNow() },
    {
      id: 'next', keys: 'shift+n', label: 'Send the suggested next step to Claude Code', group: 'Project' as const,
      when: () => free() && route.value.name === 'project' && !!api.project().data.value?.next,
      run: () => void sendToClaude(api.project().data.value!.next!.command),
    },
    ...ROUTES.filter(r => r.keys).map(r => ({
      id: `go.${r.name}`, keys: r.keys, label: r.label, group: 'Go to' as const, when: free,
      run: () => navigate(href(r.path)),
    })),
    // a view's earlier keys (G ! of the old Notifications page) still lead to it, unlisted
    ...ROUTES.flatMap(r => (r.oldKeys ?? []).map(keys => ({
      id: `go.${r.name}.${keys}`, keys, label: r.label, group: 'Go to' as const, when: free, listed: false,
      run: () => navigate(href(r.path)),
    }))),
  ]
}

export function App() {
  useEffect(() => register(globalBindings()), [])
  useEffect(() => {
    document.title = `${ROUTES.find(r => r.name === route.value.name)?.label ?? 'Home'} · neuroflow`
  }, [route.value.name])
  void appSettings.value
  return (
    <div class="ap-app">
      <a class="ap-skip" href="#ap-main">Skip to the content</a>
      <Header />
      <div class="ap-body">
        <Nav />
        <main id="ap-main" class="ap-main" tabIndex={-1}>
          <ViewFor route={route.value} />
        </main>
      </div>
      <Toasts />
      <Palette />
      <QuickCapture />
      <Shortcuts />
      <Peek />
      <TaskDrawer />
      <PushDialog />
      <MeetingCountdown />
      <AiLayer />
      <LiveOrb />
    </div>
  )
}
