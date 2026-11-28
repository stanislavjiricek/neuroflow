// The person's other machines over ssh (skills/phase-app/scripts/app_area_machines.py), key for key. The server
// probes each one in the background every minute while a window is open; GET /api/machines only reads what the
// last probe found (never ssh in a request). Every route answers 403 on a shared screen.

import { query, type Query } from '../store/query'

/** ok: it answered; unreachable: no connection (the VPN?); auth: ssh could not sign in without a prompt; no-neuroflow:
 *  no neuroflow or python3 there; version: another neuroflow there; error: anything else; unknown: not probed yet. */
export type MachineState = 'ok' | 'unreachable' | 'auth' | 'no-neuroflow' | 'version' | 'error' | 'unknown'

export interface MachineCounts {
  running: number
  /** review or blocked: the person decides */
  needs: number
  /** queued, sent or waiting */
  queued: number
}

/** A project on that machine (its local-projects.json), never a folder. */
export interface MachineProject extends MachineCounts {
  project: string
  name: string
  phase: string | null
  branch: string | null
  ahead: number | null
  behind: number | null
  /** uncommitted changes; null outside git */
  dirty: boolean | null
  tasks_open: number
}

export interface Machine extends MachineCounts {
  label: string
  /** the host alias from ~/.ssh/config */
  ssh: string
  state: MachineState
  why: string | null
  checked: string | null
  last_seen: string | null
  version: string | null
  host: string | null
  /** that machine's own consent to run the agent for a person who reaches it */
  agent_remote: boolean
  /** Claude Code found there */
  claude: boolean
  spent_today: number
  budget_today: number | null
  /** a probe runs now */
  probing: boolean
  /** as the last probe that answered found them */
  projects: MachineProject[]
}

export interface MachineIgnored {
  label: string
  ssh: string
  why: string
}

export interface Machines {
  machines: Machine[]
  /** entries of `machines:` the app cannot use, each with why */
  ignored: MachineIgnored[]
  /** seconds between probes while a window is open */
  every: number
}

export const MACHINES = '/api/machines'

export const machinesApi = {
  list: (): Query<Machines> => query(MACHINES),
}
