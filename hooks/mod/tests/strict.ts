// Helpers that keep the tests valid under the stricter declarations newer Claude Code releases ship
// (indexed access may be undefined; the hooks environment declares no timers), and the same on older ones.
import type { On } from 'claude-code'

/** The value, or a failed test naming what was missing — never a silent undefined. */
export const must = <T>(value: T | null | undefined, what = 'value'): T => {
  if (value === null || value === undefined) throw new Error(`expected ${what}, got ${String(value)}`)
  return value
}

/**
 * Waits for work a hook started without awaiting it (a detached refresh, a check that answers later).
 * The test environment runs on a real event loop; its declarations name no timer, so the one it has is typed here.
 */
export const pause = (ms: number): Promise<void> =>
  new Promise(resolve => (globalThis as unknown as { setTimeout: (done: () => void, ms: number) => unknown }).setTimeout(resolve, ms))

/**
 * Answers `ui.focus` beneath the plugins, as the engine's own focus ring would: the mod's `$.ui.focus` calls and a
 * test's own "person's Tab" both land here. Newer releases match a hook against the plugin an event names, so the
 * Tab — which names the mod as the element's owner — needs the `{ plugin: '*' }` hook; older releases answer with
 * the plain one. Both are registered, so the same test runs on either.
 */
export const stubFocus = (on: On): void => {
  on('ui.focus', () => ({}))
  on('ui.focus', { plugin: '*' } as never, () => ({}))
}

/**
 * What a command the person typed carries on newer releases (`origin`, `presentation`), spread into a
 * `$.command.run` input; older releases take the input without them and pass these through unread.
 */
export const typed = { origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } } as const
