// The board card's menu (right click, the context-menu key or Shift F10 on a project card): give the task to
// Claude where it fits now — the project's live Claude Code session when there is one, else the background — or
// choose, or open the full dialog. Each choice says where the task goes before it is sent.

import { useEffect } from 'preact/hooks'
import { aiApi } from '../../api/ai'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { api } from '../../store/data'
import { openTask } from '../../store/tasks'
import { AGENT, OPEN, autoRoute, routeText, stateWords } from './ai-model'
import { assignOpen, give, giveMenuOpen } from './ai-store'

function MenuBody({ slug, title }: { slug: string; title: string }) {
  const queue = aiApi.agent()
  useEffect(() => { void queue.load() }, [])
  const card = api.board('project').data.value?.cards.find(c => c.slug === slug)
  const item = queue.data.value?.items.find(i => i.slug === slug && OPEN.includes(i.state))
  const projectName = api.context().data.value?.project?.name ?? null
  const auto = autoRoute(queue.data.value?.live_session)
  const close = () => (giveMenuOpen.value = null)
  const send = async (to: 'auto' | 'session' | 'background') => {
    close()
    await give({ slug }, to)
  }
  return (
    <div class="ap-givemenu">
      <h2 class="ap-assign__title">{title}</h2>
      {item || card?.owner === AGENT
        ? <p class="ap-quiet">Claude has this task{item ? `: ${stateWords(item)}` : ''}.</p>
        : (
          <ul class="ap-givemenu__list">
            <li><button type="button" class="ap-givemenu__item" onClick={() => void send('auto')}>Give to Claude <span class="ap-quiet">{routeText(auto, projectName)}</span></button></li>
            {auto !== 'background' && <li><button type="button" class="ap-givemenu__item" onClick={() => void send('background')}>Give to Claude <span class="ap-quiet">in the background</span></button></li>}
            {auto !== 'session' && <li><button type="button" class="ap-givemenu__item" onClick={() => void send('session')}>Give to Claude <span class="ap-quiet">in my Claude Code session</span></button></li>}
            <li><button type="button" class="ap-givemenu__item" onClick={() => { close(); assignOpen.value = { slug } }}>Choose how it runs… <Kbd keys="shift+a" /></button></li>
          </ul>
        )}
      <ul class="ap-givemenu__list">
        <li><button type="button" class="ap-givemenu__item" onClick={() => { close(); openTask.value = { level: 'project', slug } }}>Open the task</button></li>
      </ul>
    </div>
  )
}

export function GiveMenu() {
  const open = giveMenuOpen.value
  return (
    <Dialog open={!!open} onClose={() => (giveMenuOpen.value = null)} label="Give to Claude" class="ap-givedlg" focus=".ap-givemenu__item">
      {open && <MenuBody slug={open.slug} title={open.title} />}
    </Dialog>
  )
}
