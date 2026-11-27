// The small overlays of the shell: the `?` shortcuts list, the toasts, and Peek.

import { bindings, keyLabel } from './keys'
import { Dialog } from './Dialog'
import { Kbd } from './Link'
import { closePeek, peek, shortcutsOpen } from './ui'
import { dismiss, toasts } from '../store/toasts'
import { routeFor } from '../router'
import { ViewFor } from '../views/ViewFor'

export function Shortcuts() {
  const close = () => (shortcutsOpen.value = false)
  const groups = new Map<string, { keys: string; label: string }[]>()
  for (const b of bindings.value) {
    if (b.listed === false) continue
    const list = groups.get(b.group) ?? []
    if (!list.some(x => x.keys === b.keys)) list.push({ keys: b.keys, label: b.label })
    groups.set(b.group, list)
  }
  return (
    <Dialog open={shortcutsOpen.value} onClose={close} label="Keyboard shortcuts" class="ap-keys" focus="button">
      <div class="ap-keys__head">
        <h2 class="ap-h2">Keyboard shortcuts</h2>
        <button type="button" class="ap-btn is-quiet" onClick={close}>Close <Kbd keys="escape" /></button>
      </div>
      <p class="ap-quiet ap-keys__note">Shift+click a link or card to peek at it without leaving this page.</p>
      <div class="ap-keys__grid">
        {[...groups.entries()].map(([group, list]) => (
          <section key={group} aria-label={group}>
            <h3 class="ap-label">{group}</h3>
            <dl>
              {list.map(b => (
                <div key={b.keys} class="ap-keys__row">
                  <dt><kbd class="ap-kbd">{keyLabel(b.keys)}</kbd></dt>
                  <dd>{b.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  )
}

export function Toasts() {
  return (
    <div class="ap-toasts" role="region" aria-label="Notifications">
      <div aria-live="polite" aria-atomic="false">
        {toasts.value.map(t => (
          <div key={t.id} class={`ap-toast is-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span class="ap-toast__text">{t.text}</span>
            {t.action && (
              <button type="button" class="ap-btn is-small" onClick={() => { dismiss(t.id); t.action!.run() }}>
                {t.action.label}{t.action.key && <kbd class="ap-kbd" aria-hidden="true">{t.action.key}</kbd>}
              </button>
            )}
            <button type="button" class="ap-toast__close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Peek() {
  const state = peek.value
  const url = state ? new URL(state.to, location.origin) : null
  const r = url ? routeFor(url.pathname, url.search) : null
  return (
    <Dialog open={state !== null} onClose={closePeek} label="Peek" class="ap-peek" placement="side" focus=".ap-peek__close">
      {r && (
        <div class="ap-peek__body">
          <div class="ap-peek__bar">
            <span class="ap-label">Peek</span>
            <button type="button" class="ap-btn is-quiet ap-peek__close" onClick={closePeek}>Back <Kbd keys="escape" /></button>
          </div>
          <ViewFor route={r} peek />
        </div>
      )}
    </Dialog>
  )
}
