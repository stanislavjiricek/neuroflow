// Notification settings, in Settings and on the Notifications page: the browser's permission with the button
// that asks for it, how to allow it when the browser blocks it, a switch per kind, and a test notification.

import { Glyph, type GlyphName } from '../../design/Glyph'
import { KIND_LABEL, KINDS, kindOn } from './team-model'
import {
  desktopOn, disableNotifications, dismissed, enableNotifications, notifySettings, permission, sendTest, setKind,
} from './notify'
import './team.css'

const HINT: Record<string, string> = {
  assigned: 'a card on a shared board becomes yours',
  mention: 'someone writes @ and your handle in the lounge',
  meeting: 'ten minutes before a meeting with a time',
  glia: 'a glia run in this project fails',
  conflict: 'the sync cannot merge on its own',
  chat: 'any new line in a lounge room (off until you turn it on)',
}

function State() {
  const p = permission.value
  const on = desktopOn.value
  const [glyph, word]: [GlyphName, string] =
    p === 'unsupported' ? ['none', 'This browser has no desktop notifications']
      : p === 'denied' ? ['warn', 'Blocked in this browser']
        : on ? ['current', 'On: alerts pop up while the app is in the background']
          : p === 'granted' ? ['not-started', 'Off (the browser allows them)']
            : ['not-started', 'Off: the browser has not been asked yet']
  return <p class="ap-notify__state" role="status"><Glyph name={glyph} /> <span>{word}</span></p>
}

export function HowToAllow() {
  return (
    <div class="ap-notify__how" id="ap-notify-how">
      <p><b>Your browser blocks notifications for this page.</b> Only you can allow them, in the browser:</p>
      <ol>
        <li>Click the site icon at the left of the address bar (a padlock or two sliders).</li>
        <li>Open <i>Site settings</i> or <i>Permissions</i> and set <i>Notifications</i> to <i>Allow</i>.</li>
        <li>Reload this page, then press <i>Enable notifications</i> again.</li>
      </ol>
      <p class="ap-quiet">Firefox: the same icon, then <i>Connection secure</i> → <i>More information</i> → <i>Permissions</i>. Safari: Settings → Websites → Notifications. If your system silences notifications (Do not disturb, Focus), allow the browser there as well.</p>
    </div>
  )
}

export function NotificationSettings() {
  const p = permission.value
  const on = desktopOn.value
  const settings = notifySettings.value
  return (
    <div class="ap-notify">
      <State />
      <div class="ap-notify__actions">
        {p !== 'unsupported' && !on && (
          <button type="button" class="ap-btn" onClick={() => void enableNotifications()}>Enable notifications</button>
        )}
        {on && <button type="button" class="ap-btn is-quiet" onClick={() => void disableNotifications()}>Turn notifications off</button>}
        <button type="button" class="ap-btn is-quiet" onClick={sendTest} disabled={p !== 'granted'}>Send a test notification</button>
      </div>
      {p === 'denied' && <HowToAllow />}
      {p === 'default' && dismissed.value && (
        <p class="ap-notify__note" role="alert"><Glyph name="soon" /> The browser did not show its question, or it was closed. Press Enable notifications again; if nothing appears, allow them in the site settings (the icon left of the address).</p>
      )}
      <fieldset class="ap-notify__kinds">
        <legend class="ap-label">Notify me when</legend>
        {KINDS.map(kind => (
          <label key={kind} class="ap-notify__kind">
            <input type="checkbox" checked={kindOn(settings, kind)} onChange={e => void setKind(kind, (e.currentTarget as HTMLInputElement).checked)} />
            <span><span class="ap-notify__kindname">{KIND_LABEL[kind]}</span> <span class="ap-quiet">{HINT[kind]}</span></span>
          </label>
        ))}
      </fieldset>
      <p class="ap-quiet">Saved to your flowie (<span class="ap-mono">app/settings.json</span>), so every machine gets them; each browser asks for its own permission. A notification pops up only while the app window is in the background; the Notifications page keeps every one of this window.</p>
    </div>
  )
}
