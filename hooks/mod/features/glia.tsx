// glia — the background service's state above the prompt (neuroflow-core → glia; lib/glia.ts holds the rows).
//  - an interactive session that starts in a project with .neuroflow/glia/local/status.json gets a card above the
//    prompt: since the last visit (done, failed, cost), the running job, the queue, the rules and the limits, with the
//    variants first (not running on this machine, a rule changed and paused, the login expiring, runs on another
//    host). The card closes when the person sends a prompt.
//  - while a job runs, one line above the band; a toast when a job fails while the session is open.
//  - it reads that one file, re-read every POLL_MS and when a turn ends; it never runs glia.py, approves a rule or
//    writes a glia file. Without the mod, /neuroflow:glia says the same in prose.
//  Not built yet: the full nf-glia pane (rules, queue, logs and limits in one view) — /neuroflow:glia shows them.
// Registered before the views, so its band hook sits outside theirs and draws its rows above the band's own.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { NfGliaStatus } from '../../../types'
import { POLL_MS, STATUS_FILE, failureToast, gliaBandLine, gliaCard, newFailures, parseGliaStatus } from '../lib/glia'
import type { GliaRow, GliaTone } from '../lib/glia'
import type { NfOptions } from '../lib/options'
import { join } from '../lib/paths'
import { isQuiet } from './scope'

const scopeAtom = atom({ plugin: 'neuroflow', key: 'scope' } as const, null)
const activeCommandAtom = atom({ plugin: 'neuroflow', key: 'activeCommand' } as const, null)
const quietAtom = atom({ plugin: 'neuroflow', key: 'quietSince' } as const, null)
const gliaAtom = atom({ plugin: 'neuroflow', key: 'glia' } as const, null)

/** $.store key: when the person last saw this project's glia card (ms), across sessions. */
export const visitKey = (root: string): string => `glia.visit:${root.replace(/\\/g, '/').toLowerCase()}`

const readStatus = async ($: EngineInterface, root: string): Promise<NfGliaStatus | null> =>
  parseGliaStatus(await $.fs.read(join(root, STATUS_FILE)).then(text => (typeof text === 'string' ? text : null), () => null))

const isSilent = async ($: EngineInterface): Promise<boolean> =>
  (await read($, activeCommandAtom))?.lifecycle === 'quiet' || isQuiet(await read($, quietAtom), await $.clock.now())

/** Re-reads status.json; toasts each run that failed since the session started watching, once. */
const refresh = async ($: EngineInterface): Promise<void> => {
  const scope = await read($, scopeAtom)
  const view = await read($, gliaAtom)
  if (!scope?.isActive || scope.root === null || view === null) return
  const status = await readStatus($, scope.root)
  if (status === null) return
  const fresh = newFailures(status, view.watchingSince, view.toasted)
  if (!scope.isHeadless && !(await isSilent($))) for (const run of fresh) $.ui.toast(failureToast(run))
  await update($, gliaAtom, current => (current === null ? null : { ...current, status, toasted: [...current.toasted, ...fresh.map(run => run.job)].slice(-100) }))
}

/** Re-reads status.json every POLL_MS while the session stays in the same glia project. */
const poll = ($: EngineInterface, root: string): void => {
  $.clock.after(POLL_MS, () => {
    void (async () => {
      const scope = await read($, scopeAtom)
      if (scope?.root !== root || (await read($, gliaAtom)) === null) return
      await refresh($).catch(() => undefined)
      poll($, root)
    })().catch(() => undefined)
  })
}

const toneProps = (tone: GliaTone): Record<string, unknown> =>
  tone === 'text' ? {} : tone === 'dim' ? { dimColor: true } : { color: tone }

export const registerGlia = (on: On, opts: NfOptions): void => {
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    const result = await next(e)
    const scope = await read($, scopeAtom)
    const status = scope?.isActive && scope.root !== null && !scope.isHeadless ? await readStatus($, scope.root) : null
    if (scope?.root === null || scope === null || status === null) {
      await update($, gliaAtom, () => null)
      return result
    }
    const now = await $.clock.now()
    const key = visitKey(scope.root)
    const visited = Number(await $.store.get(key).catch(() => 0)) || 0
    await $.store.set(key, now).catch(() => undefined)
    const since = Math.max(visited, status.seenAt ?? 0)
    await update($, gliaAtom, () => ({ status, card: true, since: since > 0 ? since : null, watchingSince: now, toasted: [] }))
    poll($, scope.root)
    return result
  }).catch(($, e, next) => next(e))

  // The card has said its piece once the person writes to the model.
  on('prompt.submit', { origin: { kind: /^(composer|bridge)$/ } }, async ($, e, next) => {
    if ((await read($, gliaAtom))?.card === true) await update($, gliaAtom, view => (view === null ? null : { ...view, card: false }))
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', { reason: /^(answer|aborted|error|refusal)$/ }, async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) await refresh($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (opts.band === 'off' || e.props.hasSurvey) return next(e)
    const view = await read($, gliaAtom)
    const scope = await read($, scopeAtom)
    if (view === null || !scope?.isActive || scope.isHeadless || (await isSilent($))) return next(e)
    const now = await $.clock.now()
    const columns = e.props.bodyColumns
    const line = gliaBandLine(view.status, now, columns)
    const rows: GliaRow[] = view.card ? gliaCard(view.status, now, view.since, columns) : line === null ? [] : [line]
    if (rows.length === 0) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const below = await next(e)
    return (
      <Box flexDirection="column">
        {rows.map((row, at) => (
          <Text key={`nf-glia-${at}`} {...toneProps(row.tone)} wrap="truncate-end">
            {row.text}
          </Text>
        ))}
        {below}
      </Box>
    )
  }).catch(($, e, next) => next(e))
}
