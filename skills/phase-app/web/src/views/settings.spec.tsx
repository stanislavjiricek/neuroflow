// Settings → Updates: what a user.yaml value of auto_migrate and update_check means (absent is the default), the two
// choices rendered with the default first and marked, and a pick written with the call every user key takes from the
// app (POST /api/settings {user}), shown at once and put back when the server refuses it.

import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsOf } from '../api/normalize'
import { MockApi } from '../mock/server'
import { api } from '../store/data'
import { toasts } from '../store/toasts'
import { UPDATE_KEYS, USER_KEYS, Updates, saveUpdateKey, updateChoice } from './Settings'

let host: HTMLDivElement
let mock: MockApi
let posts: unknown[]

/** The app's fetch answered by the mock API, as `vite preview` serves it; every POST body is kept. */
function serve(refuse = false) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const method = init?.method ?? 'GET'
    if (method === 'POST') posts.push(JSON.parse(String(init?.body)))
    if (refuse && method === 'POST') return new Response('{"error":"user.yaml is not writable"}', { status: 500 })
    const r = mock.handle(method, String(input), init?.body as string | undefined)
    return new Response(JSON.stringify(r.json), { status: r.status })
  })
}

function Host() {
  return <Updates user={api.settings().data.value?.user ?? {}} />
}

// by the value property: a radio's value is "on" until set, so Preact never writes value="on" as an attribute
const radio = (name: string, value: string) =>
  [...host.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].find(i => i.value === value)!
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) })

beforeEach(() => {
  posts = []
  mock = new MockApi({ today: '2026-11-27' })
  api.settings().set(settingsOf(mock.handle('GET', '/api/settings').json))
  toasts.value = []
  host = document.createElement('div')
  document.body.appendChild(host)
})

afterEach(() => {
  render(null, host)
  host.remove()
})

describe('Settings → Updates', () => {
  it('reads a value as the scripts do: absent or unknown is the default', () => {
    expect(UPDATE_KEYS).toEqual({ auto_migrate: 'off', update_check: 'on' })
    for (const v of [undefined, null, '', 'maybe', 'off', 'no', 'false', false, 0]) expect(updateChoice('auto_migrate', v)).toBe('off')
    for (const v of ['on', 'yes', 'true', ' On ', 'YES', true]) expect(updateChoice('auto_migrate', v)).toBe('on')
    for (const v of [undefined, null, '', 'maybe', 'on', 'yes', 'true', true, 1]) expect(updateChoice('update_check', v)).toBe('on')
    for (const v of ['off', 'no', 'false', ' OFF ', 'No', false]) expect(updateChoice('update_check', v)).toBe('off')
    expect(USER_KEYS['auto_migrate']!.label).toBe('Migrate on its own when a project is behind')
    expect(USER_KEYS['update_check']!.label).toBe('Check for a newer neuroflow')
  })

  it('shows both defaults when user.yaml has neither key, each choice with its default first', () => {
    act(() => render(<Host />, host))
    const legends = [...host.querySelectorAll('legend')].map(l => l.textContent)
    expect(legends).toEqual(['Migrate on its own when a project is behind', 'Check for a newer neuroflow'])
    const options = (name: string) => [...host.querySelectorAll(`input[name="${name}"]`)].map(i => i.parentElement!.textContent)
    expect(options('auto_migrate')).toEqual(['Off (default)', 'On'])
    expect(options('update_check')).toEqual(['On (default)', 'Off'])
    expect(radio('auto_migrate', 'off').checked).toBe(true)
    expect(radio('update_check', 'on').checked).toBe(true)
    // when each starts: with the mod as a terminal session starts, and without it at the first neuroflow command
    expect(host.textContent).toContain('/neuroflow:migrate starts first in a project on an older neuroflow — with the neuroflow mod as a terminal session starts, otherwise at your first neuroflow command; it shows its plan first.')
    expect(host.textContent).toContain('At the first neuroflow command of a session (and, with the neuroflow mod, as a terminal session starts) neuroflow asks GitHub which version is published; it sends nothing about you or your projects.')
    expect(host.textContent).not.toContain('Once a session')
  })

  it('a pick is shown at once, written as {user: {key: value}}, and read back from the server', async () => {
    serve()
    act(() => render(<Host />, host))
    act(() => radio('auto_migrate', 'on').click())
    expect(radio('auto_migrate', 'on').checked).toBe(true)
    await flush()
    act(() => radio('update_check', 'off').click())
    await flush()
    expect(posts).toEqual([{ user: { auto_migrate: 'on' } }, { user: { update_check: 'off' } }])
    expect(api.settings().data.value!.user).toMatchObject({ auto_migrate: 'on', update_check: 'off' })
    expect(radio('auto_migrate', 'on').checked).toBe(true)
    expect(radio('update_check', 'off').checked).toBe(true)
    expect(toasts.value).toEqual([])
  })

  it('a refused write puts the choice back and says why, with Retry', async () => {
    serve(true)
    act(() => render(<Host />, host))
    const done = saveUpdateKey('auto_migrate', 'on')
    expect(api.settings().data.value!.user['auto_migrate']).toBe('on')
    expect(await done).toBeNull()
    await flush()
    expect(api.settings().data.value!.user['auto_migrate']).toBeNull()
    expect(radio('auto_migrate', 'off').checked).toBe(true)
    expect(toasts.value.at(-1)).toMatchObject({ kind: 'error', text: 'Could not save the setting: user.yaml is not writable', action: { label: 'Retry' } })
  })
})
