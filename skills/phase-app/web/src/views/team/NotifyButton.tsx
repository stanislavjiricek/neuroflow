// The header's notification control: "Enable notifications" until the browser allows them and the person
// turned them on (the click asks the browser, as browsers require); then the way to the center with what is
// new; "blocked" with the way to allow them when the browser refused. Each state has its glyph and its word.

import { Glyph } from '../../design/Glyph'
import { Link } from '../../shell/Link'
import { enableNotifications, notifySettings, permission, unread } from './notify'

export function NotifyButton() {
  const p = permission.value
  const on = notifySettings.value.enabled === true
  const n = unread.value
  if (p === 'unsupported') return null
  if (p === 'granted' && on) {
    const word = n ? `${n} new` : 'on'
    return (
      <Link to="/notifications" class="ap-bell is-on" aria-label={`Notifications: ${n ? `${n} new` : 'nothing new'}. Open the notifications`} title="Notifications (G then I)">
        <Glyph name={n ? 'current' : 'visited'} />
        <span class="ap-bell__word">{word}</span>
      </Link>
    )
  }
  if (p === 'denied') {
    return (
      <Link to="/notifications" class="ap-bell is-blocked" aria-label="Notifications are blocked in this browser. How to allow them" title="Notifications are blocked in this browser">
        <Glyph name="warn" />
        <span class="ap-bell__word">notifications blocked</span>
      </Link>
    )
  }
  return (
    <button type="button" class="ap-bell is-off" onClick={() => void enableNotifications()} aria-label="Enable notifications" title="Enable notifications: alerts on your computer while the app is in the background">
      <Glyph name="not-started" />
      <span class="ap-bell__word">Enable notifications</span>
    </button>
  )
}
