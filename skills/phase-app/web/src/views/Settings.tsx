// Settings: the app's own preferences (theme, density, aliases), saved to the flowie's app settings;
// then Updates, two choices of this machine's ~/.neuroflow/user.yaml the app writes (auto_migrate,
// update_check); then the person's other preferences and consents from user.yaml, read-only, each
// with the way to change it. Settings never changes a consent of user.yaml. Voice: this machine's voice settings, and
// the person's own voice profile per team, given only after they read what it allows (their consent file in that
// hive). A shared screen never sees any of it: /api/settings answers 403 there.

import { useState } from 'preact/hooks'
import { postJson } from '../api/client'
import type { Density, Settings as SettingsData, ThemePref } from '../api/types'
import { effectiveScheme } from '../design/theme'
import { Kbd } from '../shell/Link'
import { api } from '../store/data'
import { optimistic } from '../store/optimistic'
import { appSettings, saveApp } from '../store/settings'
import { Loading, PageHead, Section } from './parts'
import { NotificationSettings } from './team/parts'
import { VoiceSettingsSection } from './live/VoiceSettings'

/** user.yaml keys the app knows: what each is, whether it is a consent, and how to change it. */
export const USER_KEYS: Record<string, { label: string; consent?: boolean; how: string }> = {
  default_mode: { label: 'Personality mode', how: 'start a message with mode: teacher, executor or critic, or edit ~/.neuroflow/user.yaml' },
  task_finish: { label: 'Where a finished task goes', how: 'edit task_finish in ~/.neuroflow/user.yaml' },
  wiki_auto: { label: 'Wiki cards from sessions', consent: true, how: '/neuroflow:wiki --auto' },
  app_presence: { label: 'Show that you are online', consent: true, how: '/neuroflow:app asks before presence is shared' },
  app_live: { label: 'Live sync with these hives', consent: true, how: '/neuroflow:app asks per hive; it is your choice alone' },
  app_live_all: { label: 'Everything live with these hives', consent: true, how: 'add the hive to app_live_all in ~/.neuroflow/user.yaml: your choice alone' },
  name: { label: 'Name', how: '/neuroflow:flowie (profile)' },
  flowie_handle: { label: 'flowie handle', how: '/neuroflow:setup' },
  flowie_repo: { label: 'flowie repository', how: '/neuroflow:flowie --link' },
  hives: { label: 'Hives', how: '/neuroflow:hive --init' },
  writing_style: { label: 'Writing style', how: '/neuroflow:flowie (profile)' },
  auto_issue_reporting: { label: 'Draft issue reports', consent: true, how: '/neuroflow:fails asks; or edit ~/.neuroflow/user.yaml' },
  glia: { label: 'glia on this machine', consent: true, how: '/neuroflow:glia' },
  wiki_consolidate: { label: 'Wiki consolidation', how: '/neuroflow:wiki --consolidate' },
  news_seen: { label: 'News seen up to', how: '/neuroflow:news' },
  zotero: { label: 'Zotero', how: '/neuroflow:ideation asks once' },
  auto_migrate: { label: 'Migrate on its own when a project is behind', how: 'Settings → Updates, /neuroflow:migrate asks once, or edit ~/.neuroflow/user.yaml' },
  update_check: { label: 'Check for a newer neuroflow', how: 'Settings → Updates, or edit ~/.neuroflow/user.yaml' },
}

/** The user.yaml keys Settings → Updates writes, each with the choice its absence means (neuroflow-core → Personal
 *  layer): auto_migrate is on only for on, yes or true; update_check is off only for off, no or false. */
export const UPDATE_KEYS = { auto_migrate: 'off', update_check: 'on' } as const
export type UpdateKey = keyof typeof UPDATE_KEYS
type OnOff = 'on' | 'off'

/** What a user.yaml value of an Updates key means: absent, empty or a word the scripts do not read is the default. */
export function updateChoice(key: UpdateKey, value: unknown): OnOff {
  const word = typeof value === 'string' ? value.trim().toLowerCase() : typeof value === 'boolean' ? String(value) : ''
  if (key === 'auto_migrate') return ['on', 'yes', 'true'].includes(word) ? 'on' : 'off'
  return ['off', 'no', 'false'].includes(word) ? 'off' : 'on'
}

/**
 * Writes one Updates key to ~/.neuroflow/user.yaml with the call every user key takes from the app (HiveScope's
 * app_hives): POST /api/settings {user: {key: value}}, then a reread. The choice shows at once; a refusal puts the
 * screen back and says why.
 */
export function saveUpdateKey(key: UpdateKey, value: OnOff): Promise<unknown> {
  const q = api.settings()
  return optimistic<unknown>({
    failure: 'Could not save the setting',
    apply: () => {
      const before = q.data.value
      if (before) q.set({ ...before, user: { ...before.user, [key]: value } })
      return () => {
        if (before) q.set(before)
      }
    },
    request: () => postJson<unknown>('/api/settings', { user: { [key]: value } }),
    done: () => api.settings().invalidate(),
  })
}

/** Settings → Updates: whether /neuroflow:migrate starts on its own when a project is behind, and the update check. */
export function Updates({ user }: { user: SettingsData['user'] }) {
  return (
    <>
      <Choice name="auto_migrate" label={USER_KEYS['auto_migrate']!.label} value={updateChoice('auto_migrate', user['auto_migrate'])}
        options={[{ id: 'off', label: 'Off (default)' }, { id: 'on', label: 'On' }]} onPick={v => void saveUpdateKey('auto_migrate', v)} />
      <p class="ap-quiet">When on, <span class="ap-mono">/neuroflow:migrate</span> starts first in a project on an older neuroflow — with the neuroflow mod as a terminal session starts, otherwise at your first neuroflow command; it shows its plan first.</p>
      <Choice name="update_check" label={USER_KEYS['update_check']!.label} value={updateChoice('update_check', user['update_check'])}
        options={[{ id: 'on', label: 'On (default)' }, { id: 'off', label: 'Off' }]} onPick={v => void saveUpdateKey('update_check', v)} />
      <p class="ap-quiet">At the first neuroflow command of a session (and, with the neuroflow mod, as a terminal session starts) neuroflow asks GitHub which version is published; it sends nothing about you or your projects. Both choices are saved to this machine’s <span class="ap-mono">~/.neuroflow/user.yaml</span>.</p>
    </>
  )
}

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'not set'
  if (Array.isArray(value)) return value.join(', ')
  return String(value)
}

function Choice<T extends string>({ name, label, value, options, onPick }: { name: string; label: string; value: T; options: { id: T; label: string }[]; onPick: (v: T) => void }) {
  return (
    <fieldset class="ap-choice">
      <legend class="ap-label">{label}</legend>
      <div class="ap-choice__row">
        {options.map(o => (
          <label key={o.id} class={`ap-choice__opt${o.id === value ? ' is-on' : ''}`}>
            <input type="radio" name={name} value={o.id} checked={o.id === value} onChange={() => onPick(o.id)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Aliases() {
  const aliases = appSettings.value.aliases ?? {}
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const add = () => {
    const k = key.trim().toLowerCase()
    if (!k || !value.trim()) return
    void saveApp({ aliases: { ...aliases, [k]: value.trim() } })
    setKey('')
    setValue('')
  }
  return (
    <div class="ap-aliases">
      <p class="ap-quiet">An alias at the start of a quick capture expands: with <span class="ap-mono">ica → Run ICA for</span>, typing <span class="ap-mono">ica sub-07</span> adds “Run ICA for sub-07”.</p>
      <ul class="ap-aliases__list">
        {Object.entries(aliases).map(([k, v]) => (
          <li key={k}>
            <span class="ap-mono">{k}</span><span class="ap-quiet">→</span><span>{v}</span>
            <button type="button" class="ap-btn is-small is-quiet" aria-label={`Remove the alias ${k}`}
              onClick={() => { const next = { ...aliases }; delete next[k]; void saveApp({ aliases: next }) }}>Remove</button>
          </li>
        ))}
      </ul>
      <form class="ap-aliases__add" onSubmit={e => { e.preventDefault(); add() }}>
        <label class="ap-field"><span class="ap-label">Alias</span><input type="text" value={key} placeholder="qc" onInput={e => setKey((e.currentTarget as HTMLInputElement).value)} /></label>
        <label class="ap-field is-wide"><span class="ap-label">Expands to</span><input type="text" value={value} placeholder="QC report for" onInput={e => setValue((e.currentTarget as HTMLInputElement).value)} /></label>
        <button type="submit" class="ap-btn">Add alias</button>
      </form>
    </div>
  )
}

export function Settings(_: { peek?: boolean }) {
  const q = api.settings()
  const theme: ThemePref = appSettings.value.theme ?? 'system'
  const density: Density = appSettings.value.density ?? 'comfortable'
  return (
    <div class="ap-view ap-settings">
      <PageHead title="Settings" sub="The app’s look and aliases are saved to your flowie, so every machine gets them." />
      <Section label="Look">
        <Choice name="theme" label={`Theme (now ${effectiveScheme(theme)})`} value={theme} onPick={v => void saveApp({ theme: v })}
          options={[{ id: 'system', label: 'Follow the system' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} />
        <p class="ap-quiet">Switch light and dark from anywhere with <Kbd keys="shift+t" />.</p>
        <Choice name="density" label="Density" value={density} onPick={v => void saveApp({ density: v })}
          options={[{ id: 'comfortable', label: 'Comfortable' }, { id: 'compact', label: 'Compact' }]} />
      </Section>
      <Section label="Aliases">
        <Aliases />
      </Section>
      <Section label="Notifications">
        <NotificationSettings />
      </Section>
      <Section label="Voice">
        <VoiceSettingsSection />
      </Section>
      <Loading q={q} what="your preferences">
        {settings => {
          // the glias and the Updates keys have a section of their own
          const keys = Object.keys(settings.user).filter(k => k !== 'glias' && !(k in UPDATE_KEYS))
          const consents = keys.filter(k => USER_KEYS[k]?.consent)
          const prefs = keys.filter(k => !USER_KEYS[k]?.consent)
          const table = (list: string[]) => (
            <dl class="ap-prefs">
              {list.map(k => (
                <div key={k} class="ap-prefs__row">
                  <dt>{USER_KEYS[k]?.label ?? k}<span class="ap-mono ap-quiet"> {k}</span></dt>
                  <dd class="ap-prefs__value">{show(settings.user[k])}{Array.isArray(settings.userKeys?.[k]) && <span class="ap-quiet"> of {(settings.userKeys![k] as string[]).join(', ')}</span>}</dd>
                  <dd class="ap-prefs__how">Change: <span class="ap-mono">{USER_KEYS[k]?.how ?? 'edit ~/.neuroflow/user.yaml'}</span></dd>
                </div>
              ))}
            </dl>
          )
          return (
            <>
              <Section label="Updates">
                <Updates user={settings.user} />
              </Section>
              <Section label="Consents">
                <p class="ap-quiet">Consents are yours to give in Claude Code, where neuroflow asks and explains. Settings shows them and never changes them.</p>
                {table(consents)}
              </Section>
              <Section label="Preferences in ~/.neuroflow/user.yaml">
                {table(prefs)}
              </Section>
              <Section label="Machines">
                <p class="ap-quiet">The other machines Home shows and Claude can work on, over ssh. The app reads them and never changes them.</p>
                <dl class="ap-prefs">
                  {(settings.machines ?? []).map(m => (
                    <div key={m.label} class="ap-prefs__row">
                      <dt>{m.label}</dt>
                      <dd class="ap-prefs__value">ssh {m.ssh}</dd>
                      <dd class="ap-prefs__how">Change: <span class="ap-mono">edit machines: in ~/.neuroflow/user.yaml</span></dd>
                    </div>
                  ))}
                  {(settings.machinesIgnored ?? []).map(m => (
                    <div key={`${m.label}-${m.ssh}`} class="ap-prefs__row">
                      <dt>{m.label || m.ssh}</dt>
                      <dd class="ap-prefs__value">ignored</dd>
                      <dd class="ap-prefs__how">{m.why}</dd>
                    </div>
                  ))}
                  {!(settings.machines ?? []).length && !(settings.machinesIgnored ?? []).length && (
                    <div class="ap-prefs__row">
                      <dt>No other machine</dt>
                      <dd class="ap-prefs__value">not set</dd>
                      <dd class="ap-prefs__how">Add one: <span class="ap-mono">{'machines: [{label: lab, ssh: my-lab-alias}]'}</span> in ~/.neuroflow/user.yaml, with the alias in ~/.ssh/config</dd>
                    </div>
                  )}
                  <div class="ap-prefs__row">
                    <dt>Claude for a person who reaches this machine<span class="ap-mono ap-quiet"> agent_remote</span></dt>
                    <dd class="ap-prefs__value">{settings.agentRemote ?? 'off'}</dd>
                    <dd class="ap-prefs__how">Change: <span class="ap-mono">agent_remote: on in this machine’s ~/.neuroflow/user.yaml</span></dd>
                  </div>
                </dl>
              </Section>
              <Section label="Glias">
                <p class="ap-quiet">Your always-on agents, each with its own repository. Home and the command centre show them; the app reads this list and never changes it.</p>
                <dl class="ap-prefs">
                  {(settings.glias ?? []).map(g => (
                    <div key={g.name} class="ap-prefs__row">
                      <dt>{g.name}</dt>
                      <dd class="ap-prefs__value ap-mono">{g.repo}</dd>
                      <dd class="ap-prefs__how">Change: <span class="ap-mono">edit glias: in ~/.neuroflow/user.yaml</span></dd>
                    </div>
                  ))}
                  {(settings.gliasIgnored ?? []).map(g => (
                    <div key={`${g.name}-${g.repo}`} class="ap-prefs__row">
                      <dt>{g.name || g.repo}</dt>
                      <dd class="ap-prefs__value">ignored</dd>
                      <dd class="ap-prefs__how">{g.why}</dd>
                    </div>
                  ))}
                  <div class="ap-prefs__row">
                    <dt>{(settings.glias ?? []).length ? 'Another glia' : 'No glia yet'}</dt>
                    <dd class="ap-prefs__value">{(settings.glias ?? []).length ? `${settings.glias!.length} registered` : 'not set'}</dd>
                    <dd class="ap-prefs__how">Make one: <span class="ap-mono">/neuroflow:glia --new</span>, or add <span class="ap-mono">{'glias: [{name: glia-nightly, repo: org/glia-nightly}]'}</span> to ~/.neuroflow/user.yaml</dd>
                  </div>
                </dl>
              </Section>
            </>
          )
        }}
      </Loading>
    </div>
  )
}
