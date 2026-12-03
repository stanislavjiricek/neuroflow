import { describe, expect, test } from 'claude-code/testing'

import { appendLine } from '../lib/memory'
import { compareVersions, computeScope, findProjectRoot, loadSnapshot, versionNotice } from '../lib/project'
import { runScript } from '../lib/scripts'
import { memIo } from './memio'
import { must } from './strict'

const CONFIG = [
  '---',
  'nf_schema: 1',
  'project_name: Oddball',
  'active_phase: data-analyze',
  'default_mode: critic',
  'raw_roots: [sourcedata/]',
  '---',
  '',
].join('\n')

describe('scope', () => {
  test('finds the project by walking up from a subfolder', async () => {
    const io = memIo({ '/work/proj/.neuroflow/project_config.md': CONFIG }, { home: '/home/me' })
    const scope = await computeScope(io, '/work/proj/scripts/analysis', true)
    expect(scope).toEqual({ isActive: true, reason: 'active', root: '/work/proj', isHeadless: false })
  })

  test('stays off outside a project, in the home folder, and in the plugin repo', async () => {
    const io = memIo({
      '/home/me/.neuroflow/project_config.md': CONFIG,
      '/dev/neuroflow/.neuroflow/project_config.md': CONFIG,
      '/dev/neuroflow/.claude-plugin/plugin.json': '{ "name": "neuroflow", "version": "0.2.22" }',
    }, { home: '/home/me' })
    expect((await computeScope(io, '/tmp/elsewhere', true)).isActive).toBe(false)
    expect((await computeScope(io, '/home/me', true)).reason).toBe('the home folder is not a project')
    const repo = await computeScope(io, '/dev/neuroflow/skills', false)
    expect(repo.reason).toBe("the plugin's own repository")
    expect(repo.isHeadless).toBe(true)
  })

  test('a git repository nested inside a project is not that project: the walk stops at the repository root', async () => {
    const io = memIo({
      '/work/proj/.neuroflow/project_config.md': CONFIG,
      '/work/proj/vendor/toolbox/.git/HEAD': 'ref: refs/heads/main\n',
      // A worktree's .git is a file: it stops the walk all the same.
      '/work/proj/wt/.git': 'gitdir: /work/proj/.git/worktrees/wt\n',
    }, { home: '/home/me' })
    expect(await findProjectRoot(io, '/work/proj/vendor/toolbox/src', '/home/me')).toBe(null)
    expect(await findProjectRoot(io, '/work/proj/wt/scripts', '/home/me')).toBe(null)
    expect((await computeScope(io, '/work/proj/vendor/toolbox', true)).reason).toBe('no neuroflow project here')
    // The project's own subfolders still find it, and the project's own repository root is checked first.
    expect(await findProjectRoot(memIo({ '/work/proj/.neuroflow/project_config.md': CONFIG, '/work/proj/.git/HEAD': 'x' }), '/work/proj/scripts', '/home/me')).toBe('/work/proj')
  })

  test('the home folder with a stray .neuroflow/project_config.md is never a project, from it or from below it', async () => {
    const io = memIo({ '/home/me/.neuroflow/project_config.md': CONFIG }, { home: '/home/me' })
    expect(await findProjectRoot(io, '/home/me/Documents/notes', '/home/me')).toBe(null)
    expect(await findProjectRoot(io, '/home/me', '/home/me')).toBe(null)
    expect(await computeScope(io, '/home/me/Documents/notes', true)).toEqual({ isActive: false, reason: 'the home folder is not a project', root: null, isHeadless: false })
    expect((await computeScope(io, '/home/me', true)).reason).toBe('the home folder is not a project')
    // Nor any folder above the home folder.
    const above = memIo({ '/home/.neuroflow/project_config.md': CONFIG }, { home: '/home/me' })
    expect(await findProjectRoot(above, '/home/me/work', '/home/me')).toBe(null)
    // A project below the home folder is found as before.
    const below = memIo({ '/home/me/work/proj/.neuroflow/project_config.md': CONFIG, '/home/me/.neuroflow/project_config.md': CONFIG }, { home: '/home/me' })
    expect((await computeScope(below, '/home/me/work/proj/data', true)).root).toBe('/home/me/work/proj')
  })

  test('Windows spellings of the home folder are the same folder', async () => {
    const io = memIo({ 'C:/Users/Me/.neuroflow/project_config.md': CONFIG }, { home: 'c:\\users\\me' })
    expect((await computeScope(io, 'C:/Users/Me', true)).isActive).toBe(false)
  })
})

describe('snapshot', () => {
  test('mirrors config, integrity markers and deadlines', async () => {
    const io = memIo({
      '/work/proj/.neuroflow/project_config.md': CONFIG,
      '/work/proj/.neuroflow/ethics/status.md': '---\nstatus: approved\nexpires: 2026-10-20\nai_processing: pseudonymised\nset_by: person\n---\n',
      '/work/proj/.neuroflow/preregistration/status.md': '---\nstatus: frozen\nfiles:\n  .neuroflow/preregistration/p.md: abc\nplanned_n: 48\nset_by: model\n---\n',
      '/work/proj/.neuroflow/timeline.md': '| Date | What | Gates |\n|---|---|---|\n| 2026-10-09 | Poster | poster |\n',
    }, { now: new Date(2026, 9, 7, 9, 0).getTime() })
    const snap = await loadSnapshot(io, '/work/proj')
    expect(snap.phase).toBe('data-analyze')
    expect(snap.mode).toBe('critic')
    expect(snap.rawRoots).toEqual(['sourcedata/'])
    expect(snap.ethics?.status).toBe('approved')
    expect(snap.ethics?.aiProcessing).toBe('pseudonymised')
    expect(snap.prereg?.files).toEqual({ '.neuroflow/preregistration/p.md': 'abc' })
    expect(snap.prereg?.plannedN).toBe(48)
    expect(snap.prereg?.setBy).toBe('model')
    expect(snap.deadlines.map(d => d.what)).toEqual(['Poster', 'ethics approval expires'])
    expect(must(snap.deadlines[0], 'the first deadline').gates).toBe('poster')
    expect(snap.problems).toEqual([])
  })

  test('a legacy config still loads, with a migrate hint', async () => {
    const io = memIo({ '/work/proj/.neuroflow/project_config.md': '# Project config\n\nproject_name: Pilot\nactive_phase: ideation\n' })
    const snap = await loadSnapshot(io, '/work/proj')
    expect(snap.dialect).toBe('legacy')
    expect(snap.phase).toBe('ideation')
    expect(snap.problems[0]).toContain('/neuroflow:migrate')
  })

  test('a newer schema is reported, not trusted', async () => {
    const io = memIo({ '/work/proj/.neuroflow/project_config.md': '---\nnf_schema: 9\nactive_phase: paper\n---\n' })
    const snap = await loadSnapshot(io, '/work/proj')
    expect(snap.problems.some(p => p.includes('nf_schema 9'))).toBe(true)
  })
})

describe('version notice', () => {
  test('the snapshot mirrors the version the project was last brought up to date to and the running plugin\'s', async () => {
    const io = memIo({
      '/work/proj/.neuroflow/project_config.md': '---\nnf_schema: 1\nactive_phase: paper\nplugin_version: 0.2.21\n---\n',
      '/plugin/.claude-plugin/plugin.json': '{ "name": "neuroflow", "version": "0.2.22" }',
    })
    const snap = await loadSnapshot(io, '/work/proj')
    expect([snap.pluginVersion, snap.runningVersion]).toEqual(['0.2.21', '0.2.22'])
    // The sentence neuroflow-core's Command lifecycle (version notice) has every command say.
    expect(versionNotice(snap)).toBe('neuroflow 0.2.22 is installed; this project is on 0.2.21 — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date')
    const legacy = await loadSnapshot(memIo({ '/work/proj/.neuroflow/project_config.md': '**Plugin version:** 0.2.20\n**Phase:** data\n' }), '/work/proj')
    expect([legacy.pluginVersion, legacy.runningVersion]).toEqual(['0.2.20', null])
  })

  test('versions compare number by number; nothing to say when current, newer or unknown', () => {
    expect(compareVersions('0.2.10', '0.2.9') > 0).toBe(true)
    expect(compareVersions('0.2', '0.2.0')).toBe(0)
    expect(versionNotice({ pluginVersion: '0.2.9', runningVersion: '0.2.10' })).toBe('neuroflow 0.2.10 is installed; this project is on 0.2.9 — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date')
    expect(versionNotice({ pluginVersion: null, runningVersion: '0.2.22' })).toBe('neuroflow 0.2.22 is installed; this project is on an older version — run /neuroflow:migrate to bring the project, your flowie and the team hive up to date')
    expect(versionNotice({ pluginVersion: '0.2.22', runningVersion: '0.2.22' })).toBe(null)
    expect(versionNotice({ pluginVersion: '0.2.23', runningVersion: '0.2.22' })).toBe(null)
    expect(versionNotice({ pluginVersion: '0.2.21', runningVersion: null })).toBe(null)
  })
})

describe('memory', () => {
  test('appendLine is idempotent and keeps what was there', async () => {
    const path = '/work/proj/.neuroflow/sessions/2026-10-07.md'
    const io = memIo({ [path]: '## 09:00 — [paper] started' })
    expect(await appendLine(io, path, '## 09:30 — [paper] draft saved (auto)')).toBe('written')
    expect(await appendLine(io, path, '## 09:30 — [paper] draft saved (auto)')).toBe('present')
    expect(io.files[path]).toBe('## 09:00 — [paper] started\n## 09:30 — [paper] draft saved (auto)\n')
  })
})

describe('scripts', () => {
  test('falls through interpreters that are not installed', async () => {
    const io = memIo({}, {
      run: argv => (argv[0] === 'python'
        ? { exitCode: 9009, stdout: '', stderr: 'Python was not found' }
        : { exitCode: 1, stdout: '{"findings": 2}', stderr: '' }),
    })
    const result = await runScript(io, 'skills/x/scripts/check.py', ['--json'])
    expect(result.python).toBe('python3')
    expect(result.exitCode).toBe(1)
    expect(io.ran[1]).toEqual(['python3', '/plugin/skills/x/scripts/check.py', '--json'])
  })

  /** An io whose clock moves only as its runs take time: each run takes `takes` ms, then rejects or answers. */
  const timedIo = (takes: (argv: readonly string[]) => number, answer: (argv: readonly string[]) => { exitCode: number; stdout: string; stderr: string } | null) => {
    let now = 1_000
    const ran: string[][] = []
    const io = {
      ...memIo({}),
      now: async () => now,
      run: async (argv: readonly string[]) => {
        ran.push([...argv])
        now += takes(argv)
        const result = answer(argv)
        if (result === null) throw new Error('rejected')
        return result
      },
    }
    return { io, ran }
  }

  test('a run stopped at its time limit is no missing interpreter: no other Python starts the script again', async () => {
    const { io, ran } = timedIo(() => 330_000, () => null)
    const result = await runScript(io, 'skills/neuroflow-core/scripts/plugin_update.py', ['--apply', '--json'], { timeoutMs: 330_000 })
    expect(ran).toEqual([['python', '/plugin/skills/neuroflow-core/scripts/plugin_update.py', '--apply', '--json']])
    expect(result).toEqual({ ok: false, exitCode: 124, stdout: '', stderr: 'plugin_update.py did not finish within 330 s', python: 'python' })
  })

  test('a rejection just short of the limit counts as the limit; the default limit is 30 s', async () => {
    const { io, ran } = timedIo(() => 29_000, () => null)
    const result = await runScript(io, 'skills/x/scripts/check.py', ['--json'])
    expect(ran.length).toBe(1)
    expect([result.exitCode, result.stderr]).toEqual([124, 'check.py did not finish within 30 s'])
  })

  test('a quick rejection is an interpreter that could not start: the next one is tried', async () => {
    const { io, ran } = timedIo(argv => (argv[0] === 'python' ? 5 : 300), argv => (argv[0] === 'python' ? null : { exitCode: 0, stdout: '{}', stderr: '' }))
    const result = await runScript(io, 'skills/x/scripts/check.py', ['--json'], { timeoutMs: 15_000 })
    expect(ran.map(argv => argv[0])).toEqual(['python', 'python3'])
    expect([result.ok, result.python]).toEqual([true, 'python3'])
    // None starts at all: the old answer.
    const none = timedIo(() => 5, () => null)
    expect(await runScript(none.io, 'skills/x/scripts/check.py', [])).toEqual({ ok: false, exitCode: 2, stdout: '', stderr: 'no Python interpreter found', python: null })
    expect(none.ran.length).toBe(3)
  })
})
