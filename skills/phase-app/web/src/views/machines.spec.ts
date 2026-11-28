// The other machines: a state is a glyph and words, a project's git state one line, which machines can take a task,
// and the mock's routes keep the server's rules (app_area_machines.py): reads only from the last probe, give and act
// refused for an unreachable machine or bad input, remote items in the command centre with their machine.

import { describe, expect, it } from 'vitest'
import type { CentreItem, GiveResult } from '../api/ai'
import type { Machine, Machines } from '../api/machines'
import { settingsOf } from '../api/normalize'
import { MockApi } from '../mock/server'
import { giveWords, routeText } from './ai/ai-model'
import { MACHINE_STATE, gitWords, machineWords, machinesFor, workWords } from './machines-model'

const api = () => new MockApi({ today: '2026-11-27', agentDelayMs: 0 })
const json = <T>(r: { status: number; json: unknown }) => r.json as T
const post = (m: MockApi, path: string, body: unknown) => m.handle('POST', path, JSON.stringify(body))
const machine = (patch: Partial<Machine>): Machine => ({
  label: 'lab', ssh: 'labsrv', state: 'ok', why: null, checked: null, last_seen: null, version: '0.2.32', host: null,
  agent_remote: true, claude: true, spent_today: 0, budget_today: null, probing: false, running: 0, needs: 0, queued: 0,
  projects: [{ project: 'oddball-eeg', name: 'Oddball', phase: null, branch: 'main', ahead: 0, behind: 0, dirty: false, tasks_open: 1, running: 0, needs: 0, queued: 0 }],
  ...patch,
})

describe('machines: the words', () => {
  it('every state has a glyph and a word, and why follows when it is not reachable', () => {
    for (const s of Object.values(MACHINE_STATE)) expect(s.word.length).toBeGreaterThan(3)
    expect(machineWords({ state: 'ok', why: null, probing: false })).toBe('reachable')
    expect(machineWords({ state: 'unreachable', why: 'no connection — VPN? (timed out)', probing: false })).toBe('unreachable — no connection — VPN? (timed out)')
    expect(machineWords({ state: 'unknown', why: null, probing: true })).toBe('checking…')
    expect(machineWords({ state: 'auth', why: null, probing: false })).toBe('ssh sign-in refused')
  })

  it('a project\'s git state reads as one line', () => {
    expect(gitWords({ branch: 'main', ahead: 0, behind: 2, dirty: false })).toBe('main · 2 behind')
    expect(gitWords({ branch: 'main', ahead: 0, behind: 0, dirty: true })).toBe('main · up to date · uncommitted changes')
    expect(gitWords({ branch: 'main', ahead: null, behind: null, dirty: false })).toBe('main · no upstream')
    expect(gitWords({ branch: null, ahead: 1, behind: 0, dirty: false })).toBe('no branch · 1 ahead')
    expect(gitWords({ branch: null, ahead: null, behind: null, dirty: null })).toBe('not a git repository')
    expect(workWords({ running: 1, needs: 2, queued: 0 })).toBe('1 running · 2 need you')
    expect(workWords({ running: 0, needs: 0, queued: 0 })).toBe('nothing for Claude')
  })

  it('only a reachable machine that holds the project and allows the agent takes a task', () => {
    const list = [machine({}), machine({ label: 'off', agent_remote: false }), machine({ label: 'down', state: 'unreachable' }),
      machine({ label: 'other', projects: [] })]
    expect(machinesFor('oddball-eeg', list).map(m => m.label)).toEqual(['lab'])
    expect(machinesFor(null, list)).toEqual([])
    expect(routeText('machine', null, 'lab')).toBe('on lab')
    expect(giveWords({ route: 'machine', machine: 'lab', slug: 'a', project: 'p', item: null } satisfies GiveResult, 'P')).toBe('sent to lab')
  })
})

describe('mock API: the other machines', () => {
  it('lists the machines from the last probe: one reachable, one unreachable as last seen', () => {
    const m = api()
    const data = json<Machines>(m.handle('GET', '/api/machines'))
    expect(data.machines.map(x => [x.label, x.state])).toEqual([['lab-server', 'ok'], ['hpc', 'unreachable']])
    const lab = data.machines[0]!
    expect([lab.running, lab.needs, lab.queued]).toEqual([1, 1, 0])
    expect(lab.projects.map(p => [p.project, p.needs, p.running])).toEqual([['oddball-eeg', 1, 0], ['sleep-spindles', 0, 1]])
    const hpc = data.machines[1]!
    expect(hpc.why).toContain('VPN?')
    expect([hpc.running, hpc.needs, hpc.queued]).toEqual([0, 0, 0])
    expect(m.handle('GET', '/api/machines?screen=1').status).toBe(403)
  })

  it('the command centre shows the reachable machine\'s items, and act goes there', () => {
    const m = api()
    const remote = () => json<{ items: CentreItem[] }>(m.handle('GET', '/api/ai/centre')).items.filter(i => i.machine)
    expect(remote().map(i => [i.machine, i.slug, i.state])).toEqual([['lab-server', 'ica-all-nights', 'running'], ['lab-server', 'epoch-oddball', 'review']])
    expect(post(m, '/api/machines/lab-server/act', { project: 'oddball-eeg', slug: 'epoch-oddball', action: 'changes' }).status).toBe(400)
    expect(post(m, '/api/machines/lab-server/act', { project: 'oddball-eeg', slug: 'epoch-oddball', action: 'merge' }).status).toBe(400)
    expect(post(m, '/api/machines/lab-server/act', { project: 'oddball-eeg', slug: 'ica-all-nights', action: 'accept' }).status).toBe(409)
    const accepted = post(m, '/api/machines/lab-server/act', { project: 'oddball-eeg', slug: 'epoch-oddball', action: 'accept' })
    expect(json<{ state: string; merged_into: string }>(accepted)).toMatchObject({ state: 'accepted', merged_into: 'main' })
    expect(remote().find(i => i.slug === 'epoch-oddball')!.state).toBe('accepted')
    expect(post(m, '/api/machines/hpc/act', { project: 'sleep-spindles', slug: 'x', action: 'cancel' }).status).toBe(503)
  })

  it('a task goes to a machine through its route or /api/ai/give, and bad input never does', () => {
    const m = api()
    const given = post(m, '/api/ai/give', { to: 'machine', machine: 'lab-server', project: 'oddball-eeg', slug: 'erp-plan' })
    expect(given.status).toBe(200)
    expect(json<GiveResult>(given)).toMatchObject({ route: 'machine', machine: 'lab-server', slug: 'erp-plan', project: 'oddball-eeg' })
    expect(post(m, '/api/machines/lab-server/give', { project: 'oddball-eeg', slug: 'erp-plan' }).status).toBe(409)
    expect(post(m, '/api/machines/lab-server/give', { project: 'oddball-eeg', title: 'Check the montage' }).status).toBe(200)
    expect(post(m, '/api/machines/hpc/give', { project: 'sleep-spindles', slug: 'a' }).status).toBe(503)
    expect(post(m, '/api/machines/nope/give', { project: 'oddball-eeg', slug: 'a' }).status).toBe(404)
    expect(post(m, '/api/machines/lab-server/give', { project: '../x', slug: 'a' }).status).toBe(400)
    expect(post(m, '/api/machines/lab-server/give', { project: 'not-there', slug: 'a' }).status).toBe(409)
    expect(post(m, '/api/machines/lab-server/give', { project: 'oddball-eeg' }).status).toBe(400)
    expect(post(m, '/api/machines/check', { label: 'nope' }).status).toBe(404)
    expect(json<{ checking: string[] }>(post(m, '/api/machines/check', {})).checking).toEqual(['lab-server', 'hpc'])
  })

  it('settings show the machines and the consent, read only', () => {
    const s = settingsOf(api().handle('GET', '/api/settings').json)
    expect(s.machines).toEqual([{ label: 'lab-server', ssh: 'labsrv' }, { label: 'hpc', ssh: 'hpc1' }])
    expect(s.machinesIgnored).toEqual([])
    expect(s.agentRemote).toBeNull()
  })
})
