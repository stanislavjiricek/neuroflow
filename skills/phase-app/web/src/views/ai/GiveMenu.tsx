// The board card's menu (right click, the context-menu key or Shift F10 on a project card): give the task to
// Claude where it fits now — the project's live Claude Code session when there is one, else the background — or
// choose, or open the full dialog; or give it to Claude on another machine that holds this project and is reachable
// now (app.py machine give there); or send it to one of the person's glias (into its inbox, for this project). Each
// choice says where the task goes before it is sent.

import { useEffect } from 'preact/hooks'
import { aiApi } from '../../api/ai'
import { gliasApi } from '../../api/glias'
import { machinesApi } from '../../api/machines'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { api } from '../../store/data'
import { openTask } from '../../store/tasks'
import { sendToGlia } from '../glias-store'
import { machinesFor } from '../machines-model'
import { AGENT, OPEN, autoRoute, routeText, stateWords } from './ai-model'
import { assignOpen, give, giveMenuOpen, giveRemote } from './ai-store'

function MenuBody({ slug, title }: { slug: string; title: string }) {
  const queue = aiApi.agent()
  const machines = machinesApi.list()
  const glias = gliasApi.list()
  useEffect(() => { void queue.load(); void machines.load(); void glias.load() }, [])
  const card = api.board('project').data.value?.cards.find(c => c.slug === slug)
  const item = queue.data.value?.items.find(i => i.slug === slug && OPEN.includes(i.state))
  const projectName = api.context().data.value?.project?.name ?? null
  const projectCard = api.context().data.value?.project?.card ?? null
  const elsewhere = machinesFor(projectCard, machines.data.value?.machines)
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
            {projectCard && elsewhere.map(m => (
              <li key={m.label}><button type="button" class="ap-givemenu__item" onClick={() => { close(); void giveRemote(m.label, { project: projectCard, slug }) }}>Give to Claude <span class="ap-quiet">{routeText('machine', null, m.label)}</span></button></li>
            ))}
            <li><button type="button" class="ap-givemenu__item" onClick={() => { close(); assignOpen.value = { slug } }}>Choose how it runs… <Kbd keys="shift+a" /></button></li>
          </ul>
        )}
      {(glias.data.value?.glias ?? []).length > 0 && (
        <ul class="ap-givemenu__list" aria-label="Send to a glia">
          {glias.data.value!.glias.map(g => (
            <li key={g.name}>
              <button type="button" class="ap-givemenu__item" onClick={() => {
                close()
                void sendToGlia(g.name, {
                  title, body: `The project task ${slug}${projectName ? ` in ${projectName}` : ''}: its notes are in the task file.`,
                  ...(projectCard ? { project: projectCard } : {}),
                  object: { kind: 'task', id: slug, title: title.slice(0, 200), ...(projectCard ? { project: projectCard } : {}) },
                })
              }}>Send to glia {g.name} <span class="ap-quiet">{g.alive ? `alive${g.machine ? ` on ${g.machine}` : ''}` : 'not alive now: it waits in its inbox'}</span></button>
            </li>
          ))}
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
