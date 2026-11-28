// The command palette (Ctrl+K): every neuroflow command with its one-line description, run through
// the bridge, plus navigation and the app's own actions. Arrows or Ctrl+J/K move, Enter runs.

import { Fragment } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { ROUTES, href, navigate } from '../router'
import { api } from '../store/data'
import { appSettings, saveApp } from '../store/settings'
import { isOffline, setOffline, syncNow } from '../store/syncnow'
import { sendToClaude } from './bridge'
import { Dialog } from './Dialog'
import { Kbd } from './Link'
import { commandItems, rank, type PaletteItem } from './palette-items'
import { captureOpen, paletteOpen, shortcutsOpen } from './ui'

function baseItems(): PaletteItem[] {
  const screen = api.context().data.value?.screen ?? false
  const nav: PaletteItem[] = ROUTES.filter(r => !r.hidden && !(screen && r.private)).map(r => ({
    id: `go:${r.name}`, group: 'Go to', title: r.label, detail: r.later ? 'coming in a later release' : undefined, keys: r.keys,
    run: () => navigate(href(r.path)),
  }))
  const theme = appSettings.value.theme ?? 'system'
  const density = appSettings.value.density ?? 'comfortable'
  const actions: PaletteItem[] = [
    { id: 'act:capture', group: 'Actions', title: 'Capture a task', detail: 'one line: title, date, #tags, @owner', keys: 'c', run: () => (captureOpen.value = true) },
    { id: 'act:keys', group: 'Actions', title: 'Show the keyboard shortcuts', keys: '?', run: () => (shortcutsOpen.value = true) },
    { id: 'act:theme', group: 'Actions', title: `Theme: ${theme === 'dark' ? 'light' : 'dark'}`, detail: 'switch light and dark; Settings sets the system default back', keys: 'shift+t', run: () => void saveApp({ theme: theme === 'dark' ? 'light' : 'dark' }) },
    { id: 'act:sync', group: 'Actions', title: 'Sync everything now', detail: 'pull every repository and send what waits in the flowie and the hives', keys: 'shift+s', run: () => void syncNow() },
    isOffline(api.sync().data.value ?? [])
      ? { id: 'act:online', group: 'Actions', title: 'Go online', detail: 'pull and send again', run: () => void setOffline(false) }
      : { id: 'act:offline', group: 'Actions', title: 'Go offline', detail: 'pull and send nothing until you go online: try things with real data', run: () => void setOffline(true) },
    { id: 'act:density', group: 'Actions', title: `Density: ${density === 'compact' ? 'comfortable' : 'compact'}`, run: () => void saveApp({ density: density === 'compact' ? 'comfortable' : 'compact' }) },
  ]
  return [...nav, ...actions]
}

export function Palette() {
  const open = paletteOpen.value
  const close = () => (paletteOpen.value = false)
  return (
    <Dialog open={open} onClose={close} label="Command palette" placement="top" class="ap-palette" focus="input">
      <PaletteBody close={close} />
    </Dialog>
  )
}

function PaletteBody({ close }: { close: () => void }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const commands = api.commands().data.value ?? []
  if (commands.length === 0) void api.commands().load()
  const all = useMemo(() => [...baseItems(), ...commandItems(commands, c => void sendToClaude(c))], [commands, appSettings.value])
  const shown = rank(all, q)
  const index = Math.min(active, Math.max(shown.length - 1, 0))

  const run = (item: PaletteItem | undefined) => {
    if (!item) return
    close()
    item.run()
  }

  const onKey = (e: KeyboardEvent) => {
    const down = e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'j')
    const up = e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'k')
    if (down) setActive(Math.min(index + 1, shown.length - 1))
    else if (up) setActive(Math.max(index - 1, 0))
    else if (e.key === 'Enter') run(shown[index])
    else return
    e.preventDefault()
    e.stopPropagation()
    requestAnimationFrame(() => document.getElementById(`ap-pal-${index}`)?.scrollIntoView({ block: 'nearest' }))
  }

  let lastGroup = ''
  return (
    <div class="ap-palette__body">
      <div class="ap-palette__field">
        <input
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="ap-pal-list"
          aria-activedescendant={shown.length ? `ap-pal-${index}` : undefined}
          aria-label="Search commands and views"
          placeholder="Search commands and views"
          autocomplete="off"
          spellcheck={false}
          value={q}
          onInput={e => {
            setQ((e.currentTarget as HTMLInputElement).value)
            setActive(0)
          }}
          onKeyDown={e => onKey(e as unknown as KeyboardEvent)}
        />
        <Kbd keys="escape" />
      </div>
      <ul id="ap-pal-list" role="listbox" class="ap-palette__list" aria-label="Results">
        {shown.length === 0 && <li class="ap-palette__empty" role="presentation">Nothing matches “{q}”. Try a command name, such as tasks or paper.</li>}
        {shown.map((item, i) => {
          const header = item.group !== lastGroup ? item.group : null
          lastGroup = item.group
          return (
            <Fragment key={item.id}>
              {header && <li role="presentation" class="ap-palette__group">{header}</li>}
              <li
                id={`ap-pal-${i}`}
                role="option"
                aria-selected={i === index}
                class={`ap-palette__item${i === index ? ' is-active' : ''}`}
                onPointerMove={() => i !== index && setActive(i)}
                onClick={() => run(item)}
              >
                <span class="ap-palette__title">{item.title}</span>
                {item.detail && <span class="ap-palette__detail">{item.detail}</span>}
                {item.keys && <Kbd keys={item.keys} />}
              </li>
            </Fragment>
          )
        })}
      </ul>
      <div class="ap-palette__foot"><Kbd keys="enter" /> run <Kbd keys="ctrl+j" /> <Kbd keys="ctrl+k" /> move</div>
    </div>
  )
}
