// Running the plugin's own portable Python checks (skills/<skill>/scripts/*.py) — the same files the
// prose tells the model to run, so every check has one executable home (charter: no third copy).
import type { NfIo } from './io'
import { join } from './paths'

export type ScriptRun = { ok: boolean; exitCode: number; stdout: string; stderr: string; python: string | null }

const CANDIDATES: readonly (readonly string[])[] = [['python'], ['python3'], ['py', '-3']]

/** The exit code of a script that did not finish within its time limit (as `timeout` reports it). */
export const TIMED_OUT = 124

/** How close to the time limit a rejection must come to be the limit's, not an interpreter that could not start. */
const TIMEOUT_MARGIN_MS = 1_000

/**
 * Runs `skills/...py` from the plugin with the first Python that answers. Exit codes follow the
 * scripts' contract: 0 clean, 1 findings, 2 usage or runtime error. Never throws.
 *
 * A rejection before the time limit means the interpreter could not start: the next one is tried. A rejection at
 * or after the limit means the script was still running and was stopped — it may have done part of its work
 * (`plugin_update.py --apply` installs through Claude Code) — so no other Python starts it again: the run ends
 * there with exit 124 and a stderr that says so.
 */
export const runScript = async (
  io: NfIo,
  script: string,
  args: readonly string[],
  init: { cwd?: string; timeoutMs?: number } = {},
): Promise<ScriptRun> => {
  const path = join(io.pluginRoot, script)
  const timeoutMs = init.timeoutMs ?? 30_000
  // A clock that cannot be read counts as no time passed: the next interpreter is tried, as before.
  const clock = async (): Promise<number> => {
    try {
      return await io.now()
    } catch {
      return Number.NaN
    }
  }
  for (const python of CANDIDATES) {
    const startedAt = await clock()
    try {
      const result = await io.run([...python, path, ...args], { cwd: init.cwd, timeoutMs })
      // 9009 and these messages mean "no such interpreter" (Windows shims, the Store stub), not a script error
      const isMissing = result.exitCode === 9009 || /Python was not found|is not recognized as an internal or external command/i.test(result.stderr)
      if (isMissing) continue
      return { ok: result.exitCode === 0, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, python: python.join(' ') }
    } catch {
      if ((await clock()) - startedAt >= timeoutMs - Math.min(TIMEOUT_MARGIN_MS, timeoutMs / 2)) {
        const name = script.split('/').pop() ?? script
        return { ok: false, exitCode: TIMED_OUT, stdout: '', stderr: `${name} did not finish within ${Math.round(timeoutMs / 1000)} s`, python: python.join(' ') }
      }
      // this interpreter is not installed; try the next one
    }
  }
  return { ok: false, exitCode: 2, stdout: '', stderr: 'no Python interpreter found', python: null }
}

/** Parses a script's `--json` output; null when it is not JSON. */
export const parseJson = <T>(stdout: string): T | null => {
  try {
    return JSON.parse(stdout) as T
  } catch {
    return null
  }
}
