// Realistic, neutral fixtures for the mock API: a lab at the University of Example, the handles
// `jana` (the person at the keyboard) and `alex`, an EEG project in preprocessing. Dates are offsets
// from `today`, so the screens read the same on any day; the end-to-end tests pin today.

import type {
  Board, Card, CommandInfo, Context, Decision, Home, InboxItem, News, Project, RepoSync, Settings,
} from '../api/types'
import { PHASE_IDS } from '../design/phases'

export interface Fixtures {
  context: Context
  home: Home
  project: Project
  reasoning: Record<string, Decision[]>
  boards: Record<string, Board>
  sync: RepoSync[]
  news: News
  settings: Settings
  inbox: InboxItem[]
  commands: CommandInfo[]
  glia: Record<string, unknown>
}

const COLUMNS = ['inbox', 'ready', 'active', 'review', 'meeting', 'done', 'archive']

export function isoDay(today: string, offset: number): string {
  const d = new Date(`${today}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

export function isoAt(today: string, offset: number, hhmm: string): string {
  return `${isoDay(today, offset)}T${hhmm}:00Z`
}

function card(c: Partial<Card> & Pick<Card, 'slug' | 'title' | 'column'>): Card {
  return {
    folder: c.column, owner: null, due: null, project: 'oddball-eeg', ...c,
  }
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

  const context: Context = {
    version: '0.2.32',
    project: { name: 'oddball-eeg', card: 'oddball-eeg', phase: 'data-preprocess', glia: true },
    flowie: true,
    hives: [{ key: 'example-lab', name: 'Example Lab', repo: 'example-lab/hive' }],
    handle: 'jana',
    screen: false,
  }

  const visited = ['ideation', 'preregistration', 'grant-proposal', 'experiment', 'tool-build', 'tool-validate', 'data']
  const outputs: Record<string, string[]> = {
    ideation: ['ideation/project-proposal.md', 'ideation/literature/summary.md'],
    preregistration: ['preregistration/prereg.md (frozen)'],
    'grant-proposal': ['grant-proposal/aims.md'],
    experiment: ['experiment/oddball-paradigm.psyexp', 'experiment/timing-audit.md'],
    'tool-build': ['tool-build/lsl-markers.py'],
    'tool-validate': ['tool-validate/marker-latency.md'],
    data: ['data/bids-validation.md', 'data/participants.tsv'],
    'data-preprocess': ['data-preprocess/pipeline.md', 'data-preprocess/qc-table.md'],
  }
  const phaseSessions: Record<string, { at: string; text: string }[]> = {
    'data-preprocess': [
      { at: at(0, '09:40'), text: 'ICA fitted for sub-01 to sub-06; components labelled' },
      { at: at(-1, '15:10'), text: 'Filter settings fixed at 0.1–40 Hz after the drift check' },
    ],
    data: [{ at: at(-9, '11:05'), text: 'BIDS validator clean for 24 participants' }],
    'tool-validate': [{ at: at(-30, '14:20'), text: 'Marker latency 2.1 ms ± 0.4 against the photodiode' }],
  }

  const reasoning: Record<string, Decision[]> = {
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
        source: 'command:data', at: at(-9, '11:20'), phase: 'data',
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

  const project: Project = {
    name: 'oddball-eeg',
    card: 'oddball-eeg',
    phase: 'data-preprocess',
    phases: PHASE_IDS.map(id => ({
      id,
      state: id === 'data-preprocess' ? 'current' : id === 'data-analyze' ? 'next' : visited.includes(id) ? 'visited' : 'not-started',
      outputs: outputs[id] ?? [],
      sessions: phaseSessions[id] ?? [],
      decisions: reasoning[id]?.length ?? 0,
    })),
    integrity: [
      { id: 'ethics', label: 'Ethics', state: 'warn', detail: `Approval EX-2026-114 expires ${day(41)}` },
      { id: 'preregistration', label: 'Preregistration', state: 'ok', detail: 'Frozen; hash matches' },
      { id: 'raw', label: 'Raw data', state: 'ok', detail: 'sourcedata/ unchanged since intake' },
    ],
    deadlines: [
      { date: day(2), title: 'QC report to Alex', kind: 'task', level: 'project' },
      { date: day(7), title: 'Abstract: Example Neuroscience Meeting', kind: 'deadline' },
      { date: day(16), title: 'Lab meeting: preprocessing review', kind: 'meeting', level: 'hive:example-lab' },
      { date: day(41), title: 'Ethics approval expires', kind: 'ethics' },
      { date: day(-3), title: 'Share the channel map with the lab', kind: 'task', level: 'hive:example-lab' },
    ],
    attention: [
      { text: 'ICA not run yet for sub-07 to sub-24', severity: 'warn', level: 'project' },
      { text: 'One task is overdue: Share the channel map with the lab', severity: 'fail', level: 'hive:example-lab', ref: 'share-channel-map' },
      { text: 'Ethics approval expires in 41 days; the amendment takes about 30', severity: 'info' },
    ],
    decisions: [...(reasoning['data-preprocess'] ?? []), ...(reasoning['data'] ?? [])],
    sessions: [
      { at: at(0, '09:40'), phase: 'data-preprocess', text: 'ICA fitted for sub-01 to sub-06; components labelled' },
      { at: at(-1, '15:10'), phase: 'data-preprocess', text: 'Filter settings fixed at 0.1–40 Hz after the drift check' },
      { at: at(-2, '10:25'), phase: 'data-preprocess', text: 'Epoch rejection threshold compared at 100 and 150 µV' },
      { at: at(-9, '11:05'), phase: 'data', text: 'BIDS validator clean for 24 participants' },
    ],
    next: {
      phase: 'data-preprocess',
      command: '/neuroflow:data-preprocess',
      why: 'Eighteen participants still need ICA before the analysis can start.',
    },
    repos: [{ key: 'oddball-stimuli', name: 'oddball-stimuli' }],
  }

  const boards: Record<string, Board> = {
    project: {
      level: 'project',
      columns: COLUMNS,
      archive_after_days: 90,
      cards: [
        card({ slug: 'ica-remaining', title: 'Run ICA for sub-07 to sub-24', column: 'active', owner: 'jana', due: day(5), tags: ['eeg', 'ica'], phase: 'data-preprocess', updated: day(0) }),
        card({ slug: 'qc-report', title: 'QC report to Alex', column: 'active', owner: 'jana', due: day(2), tags: ['qc'], phase: 'data-preprocess', updated: day(-1) }),
        card({ slug: 'epoch-threshold', title: 'Document the epoch rejection threshold', column: 'review', owner: 'jana', tags: ['methods'], phase: 'data-preprocess', meeting_item: 'update', updated: day(-2) }),
        card({ slug: 'line-noise', title: 'Check line noise in the second lab', column: 'ready', owner: 'alex', due: day(9), tags: ['eeg'], phase: 'data-preprocess', updated: day(-3) }),
        card({ slug: 'erp-plan', title: 'Draft the ERP analysis script from the frozen plan', column: 'inbox', owner: null, tags: ['analysis'], phase: 'data-analyze', updated: day(-4) }),
        card({ slug: 'bids-validate', title: 'Validate BIDS for all 24 participants', column: 'done', owner: 'jana', tags: ['bids'], phase: 'data', updated: day(-9) }),
        card({ slug: 'photodiode', title: 'Photodiode latency check', column: 'done', owner: 'alex', phase: 'tool-validate', updated: day(-30) }),
        card({ slug: 'pilot-notes', title: 'Pilot session notes', column: 'archive', owner: 'jana', phase: 'experiment', updated: day(-140) }),
      ],
    },
    flowie: {
      level: 'flowie',
      columns: COLUMNS,
      archive_after_days: 90,
      cards: [
        card({ slug: 'review-manuscript', title: 'Referee report for the journal', column: 'active', owner: 'jana', due: day(6), project: null, tags: ['review'], updated: day(-1) }),
        card({ slug: 'qc-report', title: 'QC report to Alex', column: 'active', owner: 'jana', due: day(2), tags: ['qc'], updated: day(-1) }),
        card({
          slug: 'share-channel-map', title: 'Share the channel map with the lab', column: 'ready', owner: 'jana', due: day(-3),
          pointer: {
            ref: 'hive:example-lab/hive#share-channel-map', hive: 'example-lab/hive', hive_slug: 'share-channel-map',
            state: 'ok', column: 'ready', title: 'Share the channel map with the lab', owner: 'jana', due: day(-3), project: 'oddball-eeg',
          },
          team_state: 'ready',
        }),
        card({ slug: 'teaching-slides', title: 'Slides for the methods seminar', column: 'inbox', owner: 'jana', due: day(12), project: null, tags: ['teaching'], updated: day(-2) }),
        card({ slug: 'read-ica-paper', title: 'Read the ICA labelling comparison', column: 'ready', owner: 'jana', project: null, tags: ['reading'], updated: day(-5) }),
        card({ slug: 'one-to-one', title: '1:1 notes for Alex', column: 'meeting', owner: 'jana', project: null, meeting_item: 'update', meeting_note: 'QC numbers ready for the first six', updated: day(-1) }),
      ],
    },
    'hive:example-lab': {
      level: 'hive:example-lab',
      columns: COLUMNS,
      archive_after_days: 90,
      cards: [
        card({ slug: 'share-channel-map', title: 'Share the channel map with the lab', column: 'ready', owner: 'jana', due: day(-3), tags: ['eeg'], updated: day(-6) }),
        card({ slug: 'cap-sizes', title: 'Order two medium caps', column: 'active', owner: 'alex', due: day(4), project: null, tags: ['lab'], updated: day(-2) }),
        card({ slug: 'ethics-amendment', title: 'Ethics amendment for the second site', column: 'meeting', owner: 'alex', due: day(10), meeting_item: 'tension', meeting_note: 'Who signs for the second site?', updated: day(-1) }),
        card({ slug: 'preproc-review', title: 'Preprocessing review for oddball-eeg', column: 'meeting', owner: 'jana', meeting_item: 'update', meeting_note: 'Filter and threshold decisions, six participants done', updated: day(0) }),
        card({ slug: 'onboarding-wiki', title: 'Onboarding page for new students', column: 'inbox', owner: null, project: null, tags: ['wiki'], updated: day(-12) }),
        card({ slug: 'room-booking', title: 'Book the EEG room for January', column: 'done', owner: 'alex', project: null, updated: day(-8) }),
      ],
    },
    'repo:oddball-stimuli': {
      level: 'repo:oddball-stimuli',
      columns: COLUMNS,
      cards: [
        card({ slug: 'tone-levels', title: 'Calibrate tone levels to 70 dB', column: 'done', owner: 'alex', updated: day(-40) }),
        card({ slug: 'visual-set-b', title: 'Second visual stimulus set', column: 'ready', owner: 'alex', updated: day(-20) }),
      ],
    },
  }

  const home: Home = {
    projects: [
      { card: 'oddball-eeg', name: 'oddball-eeg', phase: 'data-preprocess', visited, next_deadline: { date: day(2), title: 'QC report to Alex' }, open_tasks: 5, glia: 'idle', here: true },
      { card: 'memory-fmri', name: 'memory-fmri', phase: 'paper', visited: ['ideation', 'preregistration', 'experiment', 'data', 'data-preprocess', 'data-analyze'], next_deadline: { date: day(19), title: 'Resubmission' }, open_tasks: 3, glia: null },
      { card: 'spindle-model', name: 'spindle-model', phase: 'brain-optimize', visited: ['ideation', 'brain-build'], next_deadline: null, open_tasks: 2, glia: 'running' },
      { card: 'reading-group', name: 'reading-group', phase: 'notes', visited: [], next_deadline: { date: day(-1), title: 'Pick the next paper' }, open_tasks: 1, glia: 'off' },
    ],
    flowie: { key: 'flowie', name: 'flowie', open_tasks: 5, next_deadline: { date: day(-3), title: 'Share the channel map with the lab' } },
    hives: [{ key: 'example-lab', name: 'Example Lab', open_tasks: 4, next_deadline: { date: day(4), title: 'Order two medium caps' }, next_meeting: { date: day(16), title: 'Lab meeting' } }],
  }

  const sync: RepoSync[] = [
    { key: 'project', name: 'oddball-eeg', level: 'project', state: 'synced', ahead: 0, behind: 0, last: at(0, '09:58') },
    { key: 'flowie', name: 'jana/flowie', level: 'flowie', state: 'synced', ahead: 0, behind: 0, last: at(0, '09:57') },
    { key: 'hive:example-lab', name: 'example-lab/hive', level: 'hive:example-lab', state: 'behind', ahead: 0, behind: 2, last: at(0, '09:31') },
  ]

  const news: News = {
    running: '0.2.32',
    news_seen: '0.2.31',
    marked_seen: false,
    changelog: 'https://example.org/neuroflow/changelog/',
    entries: [
      {
        version: '0.2.32',
        in_short: 'The neuroflow app: your projects, boards and inbox in a window beside Claude Code.',
        try: '/neuroflow:app',
        intro: 'A local app that opens in under a second and never waits on the network.',
        bullets: [
          'The app: Home, Project, Board, Inbox to zero, News and Health, all keyboard-first.',
          'Pointer tasks: a hive task on your flowie board, never a copy.',
          'glia watches folders and runs fixed recipes on your machine.',
        ],
        url: 'https://example.org/neuroflow/changelog/#0232',
      },
      {
        version: '0.2.31',
        in_short: 'The band keeps your keys while the dashboard is open.',
        try: null,
        intro: 'Checked over SSH as well as locally.',
        bullets: ['The band’s d shows the dashboard and keeps the keys.'],
        url: 'https://example.org/neuroflow/changelog/#0231',
      },
    ],
  }

  const settings: Settings = {
    app: { theme: 'system', density: 'comfortable', aliases: { ica: 'Run ICA for', qc: 'QC report for' }, inbox: { done: [], snoozed: {} } },
    user: {
      flowie_handle: 'jana',
      name: 'Jana Example',
      hives: ['example-lab/hive'],
      default_mode: 'critic',
      auto_issue_reporting: 'no',
      wiki_auto: 'off',
      wiki_consolidate: 'review',
      glia: 'on',
      live_sync: 'off',
      news_seen: '0.2.31',
    },
  }

  const inbox: InboxItem[] = [
    { id: 'mention-1', kind: 'mention', title: 'Alex mentioned you in the lab meeting notes', detail: 'Can @jana share the channel map before Friday?', level: 'hive:example-lab', at: at(0, '08:12'), from: 'alex' },
    { id: 'job-ica-1', kind: 'job', title: 'Background run finished: ICA for sub-01 to sub-06', detail: '6 of 6 participants, 14 min', level: 'project', at: at(0, '09:36') },
    { id: 'conflict-1', kind: 'conflict', title: 'Conflict in example-lab/hive: tasks/meeting/ethics-amendment.md', detail: 'Both of you changed the due date. The agent could not decide.', level: 'hive:example-lab', at: at(0, '09:31'), priority: true },
  ]

  const glia = {
    glia_status: 1, project: 'oddball-eeg', host: 'lab-workstation', machine_on: true,
    service: { installed: true, kind: 'task-scheduler', running: true, heartbeat: at(0, '09:59') },
    stopped: false, running: null, queue: [], queued: 0, settling: 0,
    rules: [{ id: 'intake-qc', state: 'active', detail: 'watches sourcedata/ for new .vhdr', runs_on: 'any', kind: 'watch', run: 'script' }],
    rule_errors: [], limits: [], warnings: [],
    recent: [{ at: at(-1, '18:02'), rule: 'intake-qc', unit: 'sub-24', job: 'j-24', status: 'done', usd: 0, turns: 0, minutes: 2, error: null }],
    attention: [],
  }

  return { context, home, project, reasoning, boards, sync, news, settings, inbox, commands, glia }
}
