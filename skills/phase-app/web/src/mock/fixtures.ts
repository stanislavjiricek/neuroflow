// Realistic, neutral fixtures for the mock API, in the app server's own shapes (api/wire.ts): a lab at
// the University of Example, the handles `jana` (the person at the keyboard) and `alex`, an EEG
// project in preprocessing. Dates are offsets from `today`, so the screens read the same on any day;
// the end-to-end tests pin today.

import type { Board, Card, CommandInfo, InboxItem } from '../api/types'
import type {
  WireContext, WireDecision, WireDeadline, WireHome, WireNews, WireProject, WireRepo, WireSettings,
} from '../api/wire'
import { PHASE_IDS } from '../design/phases'

export interface Fixtures {
  context: WireContext
  /** hives the person joined that the project does not name: shown only with `app_hives: all` */
  otherHives: WireContext['hives']
  home: WireHome
  project: WireProject
  reasoning: Record<string, WireDecision[]>
  boards: Record<string, Board>
  sync: WireRepo[]
  news: WireNews
  settings: WireSettings
  /** beyond the server: what the frontend would show from flowie/app/inbox.jsonl */
  inbox: InboxItem[]
  /** beyond the server: a task's notes */
  notes: Record<string, string>
  commands: (CommandInfo & { argument_hint?: string | null })[]
  glia: Record<string, unknown>
}

export const COLUMNS = [
  { id: 'inbox', label: 'inbox', closed: false, archive: false },
  { id: 'ready', label: 'ready', closed: false, archive: false },
  { id: 'active', label: 'active', closed: false, archive: false },
  { id: 'review', label: 'review', closed: false, archive: false },
  { id: 'meeting', label: 'meeting', closed: false, archive: false },
  { id: 'done', label: 'done', closed: true, archive: false },
  { id: 'archive', label: 'archive', closed: true, archive: true },
]

export const CONTEXT_ID = '3f9a1c2b7d10'

export function isoDay(today: string, offset: number): string {
  const d = new Date(`${today}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

export function isoAt(today: string, offset: number, hhmm: string): string {
  return `${isoDay(today, offset)}T${hhmm}:00Z`
}

/** A card as app_data.board sends it: tasks.py board, plus `tags` and `blocked_by` (always lists) and the
 * frontmatter scalars a task file has (phase, meeting_item, meeting_note, created, updated). */
function card(c: Partial<Card> & Pick<Card, 'slug' | 'title' | 'column'>): Card & { own: boolean } {
  return { folder: c.column, owner: null, due: null, project: 'oddball-eeg', tags: [], blocked_by: [], ...c, own: c.owner === 'jana' }
}

/** A short list for unit tests; the dev and preview servers read the real commands/*.md instead. */
export const SAMPLE_COMMANDS: CommandInfo[] = [
  { name: 'neuroflow', description: 'Main entry point for a neuroflow project.', phase: 'utility' },
  { name: 'ideation', description: 'Brainstorm a research question and explore the literature.', phase: 'ideation' },
  { name: 'data-preprocess', description: 'Run a preprocessing pipeline on ingested data — filtering, ICA, epochs and QC.', phase: 'data-preprocess' },
  { name: 'data-analyze', description: 'Run an analysis pipeline on preprocessed data.', phase: 'data-analyze' },
  { name: 'tasks', description: 'View, add, move, complete and archive tasks at every level.', phase: 'utility' },
  { name: 'meeting', description: 'Schedule meetings, prepare agendas and take structured notes.', phase: 'utility' },
  { name: 'paper', description: 'Draft a manuscript section by section through a writer and critic loop.', phase: 'paper' },
  { name: 'doctor', description: 'Health check of the setup around a neuroflow project.', phase: 'utility' },
]

export function makeFixtures(today: string, commands: CommandInfo[] = SAMPLE_COMMANDS): Fixtures {
  const day = (n: number) => isoDay(today, n)
  const at = (n: number, hhmm: string) => isoAt(today, n, hhmm)
  const deadline = (n: number, what: string, gates: string | null = null): WireDeadline => ({ date: day(n), what, gates, days_left: n })

  const context: WireContext = {
    version: '0.2.32',
    context: CONTEXT_ID,
    project: { name: 'oddball-eeg', card: 'oddball-eeg', phase: 'data-preprocess', glia: true },
    flowie: true,
    hives: [{ key: 'hive:example-lab', name: 'Example Lab', repo: 'example-lab/hive', linked: true }],
    hive_scope: { mode: 'project', linked: 1, hidden: 1, joined: 2 },
    handle: 'jana',
    screen: false,
    start: 'project',
  }

  const otherHives: WireContext['hives'] = [{ key: 'hive:methods-club', name: 'Methods Club', repo: 'example-lab/methods', linked: false }]

  const visited = ['ideation', 'preregistration', 'grant-proposal', 'experiment', 'tool-build', 'tool-validate', 'data']

  const reasoning: Record<string, WireDecision[]> = {
    'data-preprocess': [
      {
        statement: 'High-pass at 0.1 Hz before ICA, 1 Hz copy for fitting only',
        reasoning: 'A 1 Hz copy gives stable components; applying them to the 0.1 Hz data keeps the slow ERP components.',
        source: 'command:data-preprocess', at: at(-1, '15:12'), phase: 'data-preprocess',
      },
      {
        statement: 'Reject epochs above 150 µV peak to peak, not 100 µV',
        reasoning: 'At 100 µV the oddball condition loses a third of its trials in four participants.',
        source: 'command:data-preprocess', at: at(-2, '10:30'), phase: 'data-preprocess', drafted_by: 'model', approved_by: 'person',
      },
    ],
    data: [
      {
        statement: 'Keep sub-13 although the session ended 4 minutes early',
        reasoning: 'All three blocks are complete; only the resting baseline is short.',
        source: 'command:data', date: day(-9), phase: 'data',
      },
    ],
    preregistration: [
      {
        statement: 'Primary outcome: P3b amplitude at Pz, 300–500 ms',
        reasoning: 'Matches the hypothesis and the prior literature window; frozen before data collection.',
        source: 'command:preregistration', at: at(-120, '16:00'), phase: 'preregistration',
      },
    ],
    ideation: [
      {
        statement: 'Study the oddball P3b under divided attention',
        reasoning: 'The gap: no within-subject comparison of auditory and visual load.',
        source: 'command:ideation', at: at(-160, '10:00'), phase: 'ideation',
      },
    ],
  }

  const session = (n: number, time: string, phase: string, text: string) => ({ date: day(n), time, phase, text })

  const project: WireProject = {
    name: 'oddball-eeg',
    phase: 'data-preprocess',
    phases: PHASE_IDS.map(id => ({
      id,
      state: id === 'data-preprocess' ? 'current' : id === 'data-analyze' ? 'recommended' : visited.includes(id) ? 'visited' : 'other',
    })),
    integrity: {
      ethics: { status: 'approved', effective: 'approved', set_by: 'person', expires: day(41), approval_id: 'EX-2026-114', ai_processing: 'pseudonymised' },
      preregistration: { status: 'frozen', effective: 'frozen', set_by: 'person', frozen_at: at(-118, '09:00') },
    },
    deadlines: [
      deadline(-3, 'Share the channel map with the lab'),
      deadline(2, 'QC report to Alex'),
      deadline(7, 'Abstract: Example Neuroscience Meeting', 'paper'),
      deadline(16, 'Lab meeting: preprocessing review'),
      deadline(41, 'Ethics approval expires', 'data'),
    ],
    needs_attention: [
      { kind: 'overdue', text: 'One task is overdue: Share the channel map with the lab', slug: 'share-channel-map', level: 'project' },
      { kind: 'deadline', text: 'QC report to Alex is due in 2 days' },
      { kind: 'ethics', text: 'Ethics approval expires in 41 days; the amendment takes about 30' },
    ],
    decisions: [...(reasoning['data-preprocess'] ?? []), ...(reasoning['data'] ?? [])],
    sessions: [
      session(0, '09:40', 'data-preprocess', 'ICA fitted for sub-01 to sub-06; components labelled'),
      session(-1, '15:10', 'data-preprocess', 'Filter settings fixed at 0.1–40 Hz after the drift check'),
      session(-2, '10:25', 'data-preprocess', 'Epoch rejection threshold compared at 100 and 150 µV'),
      session(-9, '11:05', 'data', 'BIDS validator clean for 24 participants'),
      session(-30, '14:20', 'tool-validate', 'Marker latency 2.1 ms ± 0.4 against the photodiode'),
    ],
    repos: [],
  }

  const boards: Record<string, Board> = {
    project: {
      level: 'project',
      columns: COLUMNS,
      cards: [
        card({ slug: 'ica-remaining', title: 'Run ICA for sub-07 to sub-24', column: 'active', owner: 'jana', due: day(5), tags: ['eeg', 'ica'], phase: 'data-preprocess', created: day(-6), updated: day(-1) }),
        card({ slug: 'qc-report', title: 'QC report to Alex', column: 'active', owner: 'jana', due: day(2) }),
        card({ slug: 'epoch-threshold', title: 'Document the epoch rejection threshold', column: 'review', owner: 'jana' }),
        card({ slug: 'line-noise', title: 'Check line noise in the second lab', column: 'ready', owner: 'alex', due: day(9) }),
        card({ slug: 'erp-plan', title: 'Draft the ERP analysis script from the frozen plan', column: 'inbox', owner: null }),
        card({ slug: 'bids-validate', title: 'Validate BIDS for all 24 participants', column: 'done', owner: 'jana' }),
        card({ slug: 'photodiode', title: 'Photodiode latency check', column: 'done', owner: 'alex' }),
        card({ slug: 'pilot-notes', title: 'Pilot session notes', column: 'archive', owner: 'jana' }),
      ],
    },
    flowie: {
      level: 'flowie',
      columns: COLUMNS,
      cards: [
        card({ slug: 'review-manuscript', title: 'Referee report for the journal', column: 'active', owner: 'jana', due: day(6), project: null }),
        card({ slug: 'qc-report', title: 'QC report to Alex', column: 'active', owner: 'jana', due: day(2) }),
        card({
          slug: 'share-channel-map', title: 'Share the channel map with the lab', column: 'ready', owner: 'jana', due: day(-3),
          pointer: {
            ref: 'hive:example-lab/hive#share-channel-map', hive: 'example-lab/hive', hive_slug: 'share-channel-map',
            state: 'ok', column: 'ready', title: 'Share the channel map with the lab', owner: 'jana', due: day(-3), project: 'oddball-eeg',
          },
        }),
        card({ slug: 'teaching-slides', title: 'Slides for the methods seminar', column: 'inbox', owner: 'jana', due: day(12), project: null }),
        card({ slug: 'read-ica-paper', title: 'Read the ICA labelling comparison', column: 'ready', owner: 'jana', project: null }),
        card({ slug: 'one-to-one', title: '1:1 notes for Alex', column: 'meeting', owner: 'jana', project: null }),
      ],
    },
    'hive:methods-club': {
      level: 'hive:methods-club',
      columns: COLUMNS,
      cards: [card({ slug: 'journal-club-pick', title: 'Pick the next journal club paper', column: 'ready', owner: 'jana', due: day(3), project: null })],
    },
    'hive:example-lab': {
      level: 'hive:example-lab',
      columns: COLUMNS,
      cards: [
        card({ slug: 'share-channel-map', title: 'Share the channel map with the lab', column: 'ready', owner: 'jana', due: day(-3) }),
        card({ slug: 'cap-sizes', title: 'Order two medium caps', column: 'active', owner: 'alex', due: day(4), project: null }),
        card({ slug: 'ethics-amendment', title: 'Ethics amendment for the second site', column: 'meeting', owner: 'alex', due: day(10), meeting_item: 'tension', meeting_note: 'The second site needs its own consent form' }),
        card({ slug: 'preproc-review', title: 'Preprocessing review for oddball-eeg', column: 'meeting', owner: 'jana' }),
        card({ slug: 'onboarding-wiki', title: 'Onboarding page for new students', column: 'inbox', owner: null, project: null }),
        // made in the lab meeting: in the hive's inbox with its owner, who has not triaged it yet, so the Notifications
        // page shows it (share-channel-map, in ready, was triaged: no notice)
        card({ slug: 'cap-fitting-notes', title: 'Write up the cap fitting notes', column: 'inbox', owner: 'jana', due: day(2), project: null }),
        card({ slug: 'room-booking', title: 'Book the EEG room for January', column: 'done', owner: 'alex', project: null }),
      ],
    },
  }

  const home: WireHome = {
    projects: [
      { name: 'oddball-eeg', card: 'oddball-eeg', card_level: 'hive:example-lab', status: 'active', phase: 'data-preprocess', visited: PHASE_IDS.filter(id => visited.includes(id)), next_deadline: deadline(2, 'QC report to Alex'), open_tasks: 5, glia: { set_up: true, on: true, running: false, queued: 0, failed_since_seen: 0 }, current: true },
      { name: 'memory-fmri', card: 'memory-fmri', card_level: 'flowie', status: 'active', phase: 'paper', visited: ['ideation', 'preregistration', 'experiment', 'data', 'data-preprocess', 'data-analyze'], next_deadline: deadline(19, 'Resubmission'), open_tasks: 3, glia: { set_up: false }, current: false },
      { name: 'spindle-model', card: 'spindle-model', card_level: 'flowie', status: 'active', phase: 'brain-optimize', visited: ['ideation', 'brain-build', 'brain-run'], next_deadline: null, open_tasks: 2, glia: { set_up: true, on: true, running: true, queued: 1, failed_since_seen: 0 }, current: false },
      { name: 'reading-group', card: null, card_level: null, status: null, phase: 'notes', visited: [], next_deadline: deadline(-1, 'Pick the next paper'), open_tasks: 1, glia: { set_up: true, on: false }, current: false },
    ],
  }

  const repo = (level: string, kind: WireRepo['kind'], name: string | null, state: WireRepo['state'], behind: number, last: string | null): WireRepo => ({
    level, kind, repo: name, state, ahead: 0, behind, last, remote: true, branch: 'main', error: null, conflict: null, pending: [], queued: false,
    incoming: [], outgoing: [],
  })

  const sync: WireRepo[] = [
    repo('project', 'project', 'example-lab/oddball-eeg', 'synced', 0, at(0, '09:58')),
    repo('flowie', 'flowie', 'jana/flowie', 'synced', 0, at(0, '09:57')),
    {
      ...repo('hive:example-lab', 'hive', 'example-lab/hive', 'behind', 2, at(0, '09:31')),
      incoming: [
        { sha: '9c41e07b2d5f8a3c6e1b0d4f7a2c5e8b1d3f6a90', subject: 'tasks: move cap-sizes → active', author: 'alex', at: at(0, '09:29') },
        { sha: '4be8a1c3f6d9e2b5a8c1d4f7e0b3a6c9d2f5e8b1', subject: 'meeting: lab meeting agenda', author: 'alex', at: at(0, '09:12') },
      ],
    },
  ]

  const news: WireNews = {
    running: '0.2.32',
    news_seen: '0.2.31',
    unseen: [{
      version: '0.2.32',
      in_short: 'The neuroflow app: your projects, boards and inbox in a window beside Claude Code.',
      try: '/neuroflow:app',
      intro: 'A local app that opens in under a second and never waits on the network.',
      bullets: [
        'The app: Home, Project, Board, Inbox to zero, News and Health, all keyboard-first.',
        'Pointer tasks: a hive task on your flowie board, never a copy.',
        'glia: always-on agents you deploy on your machines, each with its own repository.',
      ],
      url: 'https://example.org/neuroflow/changelog/#0232',
    }],
    recent: [{
      version: '0.2.31',
      in_short: 'The band keeps your keys while the dashboard is open.',
      try: null,
      intro: 'Checked over SSH as well as locally.',
      bullets: ['The band’s d shows the dashboard and keeps the keys.'],
      url: 'https://example.org/neuroflow/changelog/#0231',
    }],
  }

  const settings: WireSettings = {
    settings: { theme: 'system', density: 'comfortable', aliases: { ica: 'Run ICA for', qc: 'QC report for' }, inbox: { done: [], snoozed: {} } },
    // auto_migrate and update_check are not in this user.yaml: the server answers null, and Settings shows the defaults
    user: {
      default_mode: 'critic', task_finish: 'learn', wiki_auto: 'off', app_presence: 'off', app_live: [],
      auto_migrate: null, update_check: null, glias: ['glia-nightly', 'glia-lit'],
    },
    flowie: true,
    user_keys: {
      default_mode: ['teacher', 'executor', 'critic'], task_finish: ['learn', 'meeting', 'done', 'ask'],
      wiki_auto: ['ask', 'off'], app_presence: ['on', 'off'], app_live: 'list',
      auto_migrate: ['on', 'off'], update_check: ['on', 'off'], glias: 'read-only',
    },
    machines: [{ label: 'lab-server', ssh: 'labsrv' }, { label: 'hpc', ssh: 'hpc1' }],
    machines_ignored: [],
    agent_remote: null,
    glias: [{ name: 'glia-nightly', repo: 'ana/glia-nightly' }, { name: 'glia-lit', repo: 'ana/glia-lit' }],
    glias_ignored: [],
  }

  const inbox: InboxItem[] = [
    { id: 'mention-1', kind: 'mention', title: 'Alex mentioned you in the lab meeting notes', detail: 'Can @jana share the channel map before Friday?', level: 'hive:example-lab', at: at(0, '08:12'), from: 'alex' },
    { id: 'job-ica-1', kind: 'job', title: 'Background run finished: ICA for sub-01 to sub-06', detail: '6 of 6 participants, 14 min', level: 'project', at: at(0, '09:36') },
    { id: 'conflict-1', kind: 'conflict', title: 'Conflict in example-lab/hive: tasks/meeting/ethics-amendment.md', detail: 'Both of you changed the due date. The agent could not decide.', level: 'hive:example-lab', at: at(0, '09:31'), priority: true },
  ]

  const glia = {
    set_up: true, glia_status: 1, project: 'oddball-eeg', host: 'lab-workstation', machine_on: true,
    service: { installed: true, kind: 'task-scheduler', running: true, heartbeat: at(0, '09:59') },
    stopped: false, running: null, queue: [], queued: 0, settling: 0,
    rules: [{ id: 'intake-qc', state: 'active', detail: 'watches sourcedata/ for new .vhdr', runs_on: 'any', kind: 'watch', run: 'script' }],
    rule_errors: [], limits: [], warnings: [],
    recent: [{ at: at(-1, '18:02'), rule: 'intake-qc', unit: 'sub-24', job: 'j-24', status: 'done', usd: 0, turns: 0, minutes: 2, error: null }],
    attention: [],
  }

  const notes = { 'ica-remaining': 'Use the 1 Hz copy for fitting.\n\nLabel components with the lab’s checklist before removing any.' }

  return {
    context, otherHives, home, project, reasoning, boards, sync, news, settings, inbox, notes, glia,
    commands: commands.map(c => ({ ...c, argument_hint: null })),
  }
}
