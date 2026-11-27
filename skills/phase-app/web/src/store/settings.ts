// The person's app preferences (flowie/app/settings.json through /api/settings): theme, density,
// aliases and the inbox's done and snoozed items. Saved optimistically; until the server answers,
// the last choice is kept in this browser so the first paint already has the right theme.

import { computed } from '@preact/signals'
import { postJson } from '../api/client'
import type { AppSettings, Settings } from '../api/types'
import { applyTheme } from '../design/theme'
import { api } from './data'
import { optimistic } from './optimistic'

const LOCAL = 'nf-app-look'

export const appSettings = computed<AppSettings>(() => api.settings().data.value?.app ?? readLocal())

function readLocal(): AppSettings {
  try {
    return JSON.parse(localStorage.getItem(LOCAL) ?? '{}') as AppSettings
  } catch {
    return {}
  }
}

function writeLocal(app: AppSettings): void {
  try {
    localStorage.setItem(LOCAL, JSON.stringify({ theme: app.theme, density: app.density }))
  } catch {
    // private windows may refuse storage; the server keeps the setting
  }
}

export function applyLook(app: AppSettings, doc: Document = document): void {
  applyTheme(app.theme ?? 'system', doc)
  doc.documentElement.setAttribute('data-density', app.density ?? 'comfortable')
}

/**
 * Saves the app settings: POST /api/settings {settings} with the whole object (the server answers
 * `{settings: true}`, not the settings), so the screen keeps the optimistic value.
 */
export function saveApp(patch: Partial<AppSettings>): Promise<unknown> {
  const q = api.settings()
  let next: Settings | null = null
  return optimistic<unknown>({
    failure: 'Could not save the setting',
    apply: () => {
      const before = q.data.value
      const value: Settings = { app: { ...(before?.app ?? readLocal()), ...patch }, user: before?.user ?? {}, userKeys: before?.userKeys }
      next = value
      q.set(value)
      writeLocal(value.app)
      applyLook(value.app)
      return () => {
        if (before) {
          q.set(before)
          applyLook(before.app)
          writeLocal(before.app)
        }
      }
    },
    request: () => postJson<unknown>('/api/settings', { settings: next?.app ?? patch }),
  })
}

/** The look stored in this browser, applied before the first paint. */
export function applyStoredLook(): void {
  applyLook(readLocal())
}
