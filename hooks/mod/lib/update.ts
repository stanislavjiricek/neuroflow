// The update notice and the one-key update → reload → migrate chain (neuroflow-core → Command lifecycle, step 3;
// commands/migrate.md → --update), as the mod runs them. Pure, no `$`: features/status.ts asks plugin_update.py
// whether a newer neuroflow is published as an interactive session starts, and features/views.tsx offers it on the
// band (`u`). The network and Claude Code's CLI stay in the one executable home of the check,
// skills/neuroflow-core/scripts/plugin_update.py; the mod only reads its JSON.
//
// The chain across a reload: a yes on `u` stores `update.pending` ($.store, kept across reloads and sessions) as
// `apply`, with the project where the person said yes; once Claude Code installed the newer version it becomes
// `reload`; the module that loads after the reload (or a restart) finds it, and with the new version running starts
// /neuroflow:migrate in that project, once.
import type { NfUpdate } from '../../../types'
import { manifestVersion } from './config'
import { asString, parseLegacyConfig, parseYamlSubset, splitFrontmatter } from './frontmatter'
import type { NfIo } from './io'
import { fold, join, toSlash } from './paths'
import { compareVersions, versionNotice } from './project'

export const UPDATE_SCRIPT = 'skills/neuroflow-core/scripts/plugin_update.py'
export const MIGRATE_COMMAND = 'neuroflow:migrate'
/** Claude Code's own command that loads the installed plugins again. */
export const RELOAD_COMMAND = 'reload-plugins'
/** `$.store` key: the update the person said yes to, until /neuroflow:migrate has started with the new version. */
export const UPDATE_PENDING = 'update.pending'
/**
 * `$.store` key: the published version the marketplace Claude Code installs neuroflow from did not offer when the
 * person said yes to it; the notice for that version is not shown again (a still newer one is).
 */
export const UPDATE_UNAVAILABLE = 'update.unavailable'

/** How long the session-start check may take (one GET, 4 s by default, plus Python's start). */
export const CHECK_TIMEOUT_MS = 15_000
/** How long `claude plugin update` may take through plugin_update.py --apply (its own limit is 300 s). */
export const APPLY_TIMEOUT_MS = 330_000
/** After a session starts (or the plugins reload): when the mod may start /neuroflow:migrate — never inside the start. */
export const AFTER_START_MS = 1_500
/** An `apply` older than this was cut off (Claude Code closed while it ran): forgotten. */
export const APPLY_STALE_MS = 10 * 60_000
/** Any pending update older than this is forgotten. */
export const PENDING_STALE_MS = 24 * 60 * 60_000

/** A version as plugin.json writes it (`0.2.36`), as plugin_update.py checks it. */
export const isVersion = (value: unknown): value is string => typeof value === 'string' && /^\d+(\.\d+){1,3}$/.test(value)

/** What `plugin_update.py --json` prints, as far as the mod reads it (spec: state, running, published, line, why). */
export type UpdateCheck = { state?: unknown; running?: unknown; published?: unknown; line?: unknown; why?: unknown }

/** The band's notice from the check: only `state: "newer"` with both versions makes one; anything else, none. */
export const updateFromCheck = (check: UpdateCheck | null): NfUpdate | null => {
  if (check === null || typeof check !== 'object' || check.state !== 'newer') return null
  const { running, published } = check
  if (!isVersion(running) || !isVersion(published) || compareVersions(published, running) <= 0) return null
  return { step: 'notice', running, to: published }
}

/**
 * The notice, unless its version is the one the marketplace did not offer when the person said yes to it
 * (`unavailable`, the value stored under UPDATE_UNAVAILABLE): a still newer version shows again.
 */
export const shownNotice = (notice: NfUpdate | null, unavailable: unknown): NfUpdate | null =>
  notice !== null && notice.step === 'notice' && notice.to === unavailable ? null : notice

/** What `plugin_update.py --apply --json` prints (outcome, running, installed, reload_needed, plugin, why). */
export type UpdateApply = { outcome?: unknown; running?: unknown; installed?: unknown; reload_needed?: unknown; plugin?: unknown; why?: unknown }

/**
 * What the mod does once the install ran: say why it did not, reload for the installed version, say that the
 * marketplace does not offer the version yet (nothing was installed), or migrate now.
 */
export type ApplyStep = { kind: 'failed'; why: string } | { kind: 'reload'; to: string } | { kind: 'unavailable'; to: string } | { kind: 'current' }

const lastLine = (text: string): string =>
  text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '')
    .pop() ?? ''

const clip = (text: string, max = 160): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/**
 * The install's result: `failed` (with plugin_update.py's `why`, else its last error line); `reload` when the
 * installed version is newer than the running one (`offered`, the version the notice offered, when the script names
 * none); `unavailable` when nothing newer was installed and the installed version (or the running one, when the
 * script names no installed one) is still older than `offered` — the marketplace Claude Code installs neuroflow from
 * does not offer it yet; else `current`.
 */
export const applyStep = (result: UpdateApply | null, stderr: string, offered: string): ApplyStep => {
  if (result === null || typeof result !== 'object') return { kind: 'failed', why: clip(lastLine(stderr) || 'plugin_update.py gave no answer') }
  if (result.outcome !== 'updated' && result.outcome !== 'up_to_date') {
    const why = typeof result.why === 'string' && result.why.trim() !== '' ? result.why.trim() : lastLine(stderr) || 'Claude Code could not update it'
    return { kind: 'failed', why: clip(why) }
  }
  if (result.reload_needed === true) return { kind: 'reload', to: isVersion(result.installed) ? result.installed : offered }
  const has = isVersion(result.installed) ? result.installed : isVersion(result.running) ? result.running : null
  if (has !== null && compareVersions(has, offered) < 0) return { kind: 'unavailable', to: offered }
  return { kind: 'current' }
}

/**
 * The update the person said yes to, as `$.store` keeps it under UPDATE_PENDING. `root`: the project (folded) where
 * the yes was given — /neuroflow:migrate starts there only; a value stored without one belongs to any project.
 */
export type UpdatePending = { step: 'apply' | 'reload'; from: string; to: string; at: number; root?: string }

/** The stored pending update, or null when there is none or the value is not one (an older shape, a hand edit). */
export const asPending = (value: unknown): UpdatePending | null => {
  if (value === null || typeof value !== 'object') return null
  const item = value as { step?: unknown; from?: unknown; to?: unknown; at?: unknown; root?: unknown }
  if ((item.step !== 'apply' && item.step !== 'reload') || !isVersion(item.from) || !isVersion(item.to)) return null
  if (typeof item.at !== 'number' || !Number.isFinite(item.at)) return null
  const pending: UpdatePending = { step: item.step, from: item.from, to: item.to, at: item.at }
  if (typeof item.root === 'string' && item.root !== '') pending.root = item.root
  return pending
}

/** Whether a pending update belongs to the project at `root`: the one where the person said yes (or any, for one stored without). */
export const pendingIn = (pending: UpdatePending | null, root: string): boolean => pending !== null && (pending.root === undefined || pending.root === fold(root))

/**
 * What a session start does with a pending update: `migrate` once the version it installs runs (the running version
 * at or past `to` — after the reload, or for an `apply` whose install landed before the module that ran it was
 * dropped); `keep` while it waits (a `reload` before the new version loaded: the band offers `u` for
 * /reload-plugins; an `apply` under ten minutes old); `clear` for an `apply` cut off, anything a day old or dated in
 * the future by more than that; `none` without one.
 */
export const pendingAction = (pending: UpdatePending | null, running: string | null, nowMs: number): 'none' | 'clear' | 'keep' | 'migrate' => {
  if (pending === null) return 'none'
  const age = nowMs - pending.at
  if (age > PENDING_STALE_MS || age < -PENDING_STALE_MS) return 'clear'
  const loaded = running !== null && compareVersions(running, pending.to) >= 0
  if (pending.step === 'apply') return loaded ? 'migrate' : age > APPLY_STALE_MS ? 'clear' : 'keep'
  return loaded ? 'migrate' : 'keep'
}

/** A top-level `key: value` line of user.yaml, read as news.py's read_user reads it (no space before the colon). */
const USER_KEY_LINE = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*?))?[ \t]*$/

/** A user.yaml value as news.py's `clean` leaves it: no ` #comment`, unquoted, trimmed. */
const cleanValue = (raw: string): string => {
  let value = raw.trim().replace(/\s+#.*$/, '').trim()
  if (value.length >= 2 && value[0] === value[value.length - 1] && (value[0] === '"' || value[0] === "'")) value = value.slice(1, -1)
  return value.trim()
}

/**
 * Whether `key` is switched on in ~/.neuroflow/user.yaml (neuroflow-core → Personal layer): `on`, `yes` or `true`,
 * quoted or not, any case, with or without a comment; absent, empty or anything else is off. Top-level keys only,
 * with news.py's grammar (read_user), so the mod, the app and plugin_update.py read the same value: `key:` with no
 * space before the colon, the last line of a key wins, and a leading UTF-8 BOM does not hide the first line.
 */
export const userKeyOn = (userYaml: string | null, key: string): boolean => {
  if (userYaml === null) return false
  let value: string | null = null
  for (const line of userYaml.replace(/^﻿/, '').split(/\r?\n/)) {
    const match = USER_KEY_LINE.exec(line)
    if (match !== null && match[1] === key) value = cleanValue(match[2] ?? '')
  }
  return value !== null && /^(on|yes|true)$/i.test(value)
}

/** ~/.neuroflow/user.yaml under a home folder. */
export const userYamlPath = (home: string): string => join(toSlash(home), '.neuroflow/user.yaml')

/** The person's ~/.neuroflow/user.yaml, or null (no home, no file). */
export const readUserYaml = async (io: NfIo): Promise<string | null> => {
  const home = await io.home()
  return home === undefined || home === '' ? null : io.read(userYamlPath(home))
}

/** The running neuroflow's version (the plugin's own plugin.json), or null. */
export const runningVersion = async (io: NfIo): Promise<string | null> => manifestVersion(await io.read(join(io.pluginRoot, '.claude-plugin/plugin.json')))

/**
 * Whether the project at `root` is on an older neuroflow than `running` (the version notice applies), read from its
 * project_config.md — for a session start whose snapshot is not loaded yet. Unknown running version: not behind.
 */
export const projectBehind = async (io: NfIo, root: string, running: string | null): Promise<boolean> => {
  const text = await io.read(join(root, '.neuroflow/project_config.md'))
  if (text === null) return false
  const { block, body } = splitFrontmatter(text)
  const config = block === null ? parseLegacyConfig(body) : parseYamlSubset(block)
  return versionNotice({ pluginVersion: asString(config.plugin_version), runningVersion: running }) !== null
}

/** The band's (and the now tab's) words for the update: what it says, and what its key is called. */
export const updateText = (update: NfUpdate): string =>
  update.step === 'notice'
    ? `neuroflow ${update.to} is out — you run ${update.running}`
    : update.step === 'updating'
      ? `updating neuroflow to ${update.to}…`
      : `neuroflow ${update.to} is installed`

/** The question before the update runs: what it does, the safe answer first (`Not now`). */
export const updateQuestion = (running: string, to: string): string =>
  `Update neuroflow ${running} → ${to} now? Claude Code installs it (claude plugin update), the plugins reload, then /neuroflow:migrate runs — it shows its plan before it writes anything.`

/**
 * The toasts of the chain, each in one place. A step nobody pressed a key for at that moment (the install's end, a
 * start after a reload) never fills the prompt box — the person may be typing there — so its toast says what to do.
 */
export const UPDATE_TOAST = {
  failed: (why: string): string => `neuroflow: the update did not run — ${why}`,
  /** After the install, when Claude Code did not reload by itself: the band's `u` (a press) puts /reload-plugins in the prompt. */
  reload: (to: string): string =>
    `neuroflow ${to} is installed — u on the band puts /reload-plugins in the prompt (or type it, or restart Claude Code); /neuroflow:migrate then starts`,
  /** After the install, when the marketplace Claude Code installs neuroflow from does not offer the version yet. */
  unavailable: (to: string): string =>
    `neuroflow ${to} is published, but the marketplace Claude Code installs neuroflow from does not offer it yet — nothing was installed`,
  /** `u` on the installed item, pressed while the band holds the keys. */
  reloadKey: (to: string, filled: boolean): string =>
    filled
      ? `neuroflow: /reload-plugins is in the prompt — Esc, then Enter loads neuroflow ${to}; /neuroflow:migrate then starts`
      : `neuroflow ${to} is installed — type /reload-plugins (or restart Claude Code); /neuroflow:migrate then starts`,
  loaded: (running: string): string => `neuroflow ${running} is loaded — /neuroflow:migrate starts; it shows its plan first`,
  current: (version: string): string => `neuroflow ${version} is the newest Claude Code has — /neuroflow:migrate starts; it shows its plan first`,
  auto: 'neuroflow: auto_migrate is on — /neuroflow:migrate starts; it shows its plan first',
  /** /neuroflow:migrate could not be started from code: the person types it (nothing goes into the prompt). */
  migrateFallback: 'neuroflow: type /neuroflow:migrate to bring the project up to date',
} as const
