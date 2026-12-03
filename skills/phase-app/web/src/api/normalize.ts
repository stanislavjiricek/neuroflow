// The adapters: the server's shapes (wire.ts) into the views' types (types.ts). Each reader also takes
// the view shape itself, so a cached or optimistic value passes through unchanged.

import type {
  Attention, Board, Card, ColumnSpec, CommandInfo, Context, Decision, GliaState, Home, HomeProject, InboxItem,
  IntegrityItem, News, NewsEntry, Project, Reasoning, RepoSync, Session, Settings,
} from './types'
import type {
  WireContext, WireDecision, WireGlia, WireHome, WireIntegrity, WireNews, WireProject, WireRepo, WireSettings,
} from './wire'
import type { PhaseState } from '../design/phases'

export const DEFAULT_COLUMNS = ['inbox', 'ready', 'active', 'review', 'meeting', 'done', 'archive']
export const CLOSED = ['done', 'archive']

const obj = (raw: unknown): Record<string, unknown> => (raw && typeof raw === 'object' ? raw as Record<string, unknown> : {})

// ── context ───────────────────────────────────────────────────────────────────────────────────
export function contextOf(raw: unknown): Context {
  const c = obj(raw) as Partial<WireContext>
  const project = c.project ? { ...c.project, phase: c.project.phase ?? 'ideation' } : null
  return {
    version: c.version ?? '',
    context: c.context,
    project,
    flowie: !!c.flowie,
    hives: (c.hives ?? []).map(h => ({ key: h.key.replace(/^hive:/, ''), name: h.name, repo: h.repo ?? h.name, linked: h.linked ?? true })),
    hiveScope: c.hive_scope ?? null,
    handle: c.handle ?? '',
    screen: !!c.screen,
    start: c.start,
  }
}

// ── home ──────────────────────────────────────────────────────────────────────────────────────
export function gliaState(g: WireGlia | GliaState | null | undefined): GliaState | null {
  if (g === null || g === undefined) return null
  if (typeof g === 'string') return g
  if (!g.set_up) return null
  if (g.on === false) return 'off'
  if ((g.failed_since_seen ?? 0) > 0) return 'attention'
  if (g.running) return 'running'
  return 'idle'
}

export function homeOf(raw: unknown): Home {
  const h = obj(raw) as Partial<WireHome> & Partial<Home>
  const projects: HomeProject[] = (h.projects ?? []).map((p: Record<string, unknown>) => {
    const deadline = p['next_deadline'] as { date: string; what?: string; title?: string } | null | undefined
    return {
      card: String(p['card'] ?? p['name'] ?? ''),
      name: String(p['name'] ?? p['card'] ?? ''),
      phase: String(p['phase'] ?? 'ideation'),
      visited: Array.isArray(p['visited']) ? p['visited'] as string[] : [],
      next_deadline: deadline ? { date: deadline.date, title: deadline.title ?? deadline.what ?? '' } : null,
      open_tasks: Number(p['open_tasks'] ?? 0),
      glia: gliaState(p['glia'] as WireGlia | GliaState | null),
      here: Boolean(p['here'] ?? p['current']),
    }
  })
  return { projects, flowie: h.flowie, hives: h.hives }
}

// ── project ───────────────────────────────────────────────────────────────────────────────────
const PHASE_STATE: Record<string, PhaseState> = {
  current: 'current', visited: 'visited', recommended: 'next', next: 'next', other: 'not-started', 'not-started': 'not-started',
}

export function decisionOf(d: WireDecision | Decision): Decision {
  const w = d as WireDecision & Decision
  return {
    statement: w.statement ?? '',
    source: w.source ?? '',
    reasoning: w.reasoning,
    at: w.at ?? w.date ?? '',
    phase: w.phase,
    drafted_by: w.drafted_by,
    approved_by: w.approved_by,
  }
}

function integrityItem(id: string, label: string, i: WireIntegrity | undefined): IntegrityItem {
  const effective = i?.effective ?? null
  const state: IntegrityItem['state'] =
    effective === null ? 'info'
      : ['approved', 'frozen', 'not-applicable', 'ok'].includes(effective) ? 'ok'
        : effective === 'unconfirmed' ? 'warn'
          : ['expired', 'rejected', 'broken', 'changed'].includes(effective) ? 'fail' : 'warn'
  const parts: string[] = []
  if (effective === null) parts.push('nothing recorded')
  else parts.push(effective === 'unconfirmed' ? `${i?.status ?? ''}, not confirmed by a person` : effective)
  if (i?.approval_id) parts.push(i.approval_id)
  if (i?.expires) parts.push(`expires ${i.expires}`)
  if (i?.frozen_at) parts.push(`frozen ${i.frozen_at.slice(0, 10)}`)
  return { id, label, state, detail: parts.join(' · ') }
}

const ATTENTION_SEVERITY: Record<string, Attention['severity']> = {
  overdue: 'fail', sync: 'fail', ethics: 'warn', deadline: 'warn', glia: 'warn',
}

export function projectOf(raw: unknown, card: string | null = null): Project {
  const p = obj(raw) as Partial<WireProject> & Partial<Project>
  if (Array.isArray(p.attention)) return p as Project // already a view
  const phases = (p.phases ?? []).map(x => ({ id: x.id, state: PHASE_STATE[x.state] ?? 'not-started' }))
  const sessions: Session[] = (p.sessions ?? []).map((s: Record<string, string>) => ({
    at: s['at'] ?? `${s['date']}T${s['time'] ?? '00:00'}:00`, phase: s['phase'] ?? '', text: s['text'] ?? '',
  }))
  const recommended = phases.find(x => x.state === 'next')
  const integrity = p.integrity && !Array.isArray(p.integrity)
    ? [integrityItem('ethics', 'Ethics', (p.integrity as WireProject['integrity']).ethics),
      integrityItem('preregistration', 'Preregistration', (p.integrity as WireProject['integrity']).preregistration)]
    : (p.integrity as IntegrityItem[] | undefined) ?? []
  return {
    name: p.name ?? '',
    card,
    phase: p.phase ?? phases.find(x => x.state === 'current')?.id ?? 'ideation',
    phases: phases.map(x => ({
      ...x,
      sessions: sessions.filter(s => s.phase === x.id).map(s => ({ at: s.at, text: s.text })),
    })),
    integrity,
    deadlines: ((p.deadlines ?? []) as unknown as Record<string, unknown>[]).map(d => ({
      date: String(d['date']), title: String(d['what'] ?? d['title'] ?? ''), kind: (d['gates'] as string | null) ?? (d['kind'] as string | undefined) ?? undefined,
    })),
    attention: (p.needs_attention ?? []).map(a => ({
      text: a.text, severity: ATTENTION_SEVERITY[a.kind] ?? 'info', level: a.level as Attention['level'], ref: a.slug,
    })),
    decisions: (p.decisions ?? []).map(decisionOf),
    sessions,
    next: recommended ? { phase: recommended.id, command: `/neuroflow:${recommended.id}`, why: `${recommended.id} is the recommended next phase.` } : null,
    repos: Array.isArray(p.repos) ? p.repos : [],
  }
}

export function reasoningOf(raw: unknown): Reasoning {
  const r = obj(raw) as { phase?: string | null; entries?: WireDecision[] }
  return { phase: r.phase ?? '', entries: (r.entries ?? []).map(decisionOf) }
}

// ── board ─────────────────────────────────────────────────────────────────────────────────────
export function columnsOf(board: Pick<Board, 'columns'> | undefined): ColumnSpec[] {
  const raw = board?.columns?.length ? board.columns : DEFAULT_COLUMNS
  return raw.map(c => (typeof c === 'string' ? { id: c, label: c, archive: c === 'archive' } : { ...c, label: c.label ?? c.id }))
}

export function boardOf(raw: unknown): Board {
  const b = obj(raw) as Partial<Board>
  return {
    level: b.level ?? 'project',
    columns: b.columns ?? DEFAULT_COLUMNS,
    cards: Array.isArray(b.cards) ? b.cards.map(cardOf) : [],
    archive_after_days: b.archive_after_days ?? 90,
    ...(b.read_only ? { read_only: true, source: b.source, fetched: b.fetched ?? null, ...(b.error ? { error: b.error } : {}) } : {}),
  }
}

export function cardOf(raw: Card): Card {
  return {
    ...raw,
    column: raw.column ?? raw.folder,
    folder: raw.folder ?? raw.column,
    owner: raw.owner ?? null,
    due: raw.due ?? null,
    project: raw.project ?? null,
  }
}

// ── sync ──────────────────────────────────────────────────────────────────────────────────────
export function repoOf(raw: WireRepo | RepoSync): RepoSync {
  const r = raw as WireRepo & RepoSync
  const key = r.key ?? r.level
  return {
    key,
    level: r.level ?? key,
    name: r.name ?? r.repo ?? key,
    state: r.state,
    ahead: r.ahead ?? 0,
    behind: r.behind ?? 0,
    last: r.last ?? null,
    pending: r.pending ?? [],
    error: r.error ?? null,
    conflict: r.conflict ?? null,
    remote: r.remote,
    incoming: r.incoming ?? [],
    outgoing: r.outgoing ?? [],
    everything: r.everything ?? false,
    paused: r.paused ?? false,
  }
}

export function syncOf(raw: unknown): RepoSync[] {
  const value = (raw as { repos?: unknown } | null)?.repos ?? raw
  if (Array.isArray(value)) return (value as WireRepo[]).map(repoOf)
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, Omit<RepoSync, 'key'>>).map(([key, repo]) => repoOf({ ...repo, key }))
  }
  return []
}

// ── the rest ──────────────────────────────────────────────────────────────────────────────────
export function commandsOf(raw: unknown): CommandInfo[] {
  const list = Array.isArray(raw) ? raw : (raw as { commands?: unknown } | null)?.commands
  return Array.isArray(list) ? (list as CommandInfo[]).filter(c => c && typeof c.name === 'string') : []
}

export function inboxOf(raw: unknown): InboxItem[] {
  const list = Array.isArray(raw) ? raw : (raw as { items?: unknown } | null)?.items
  return Array.isArray(list) ? (list as InboxItem[]) : []
}

export function newsOf(raw: unknown): News {
  const n = obj(raw) as Partial<WireNews> & Partial<News>
  if (Array.isArray(n.entries)) return { running: n.running ?? '', news_seen: n.news_seen ?? null, unseen: n.unseen as string[] ?? [], entries: n.entries }
  const unseen = (n.unseen ?? []) as NewsEntry[]
  const seen = new Set<string>()
  const entries = [...unseen, ...((n.recent ?? []) as NewsEntry[])].filter(e => !seen.has(e.version) && seen.add(e.version))
  return { running: n.running ?? '', news_seen: n.news_seen ?? null, unseen: unseen.map(e => e.version), entries }
}

export function settingsOf(raw: unknown): Settings {
  const s = obj(raw) as Partial<WireSettings> & Partial<Settings>
  return {
    app: (s.app ?? s.settings ?? {}) as Settings['app'],
    user: (s.user ?? {}) as Settings['user'],
    userKeys: s.userKeys ?? s.user_keys,
    machines: s.machines ?? [],
    machinesIgnored: s.machinesIgnored ?? s.machines_ignored ?? [],
    agentRemote: s.agentRemote ?? s.agent_remote ?? null,
    glias: s.glias ?? [],
    gliasIgnored: s.gliasIgnored ?? s.glias_ignored ?? [],
  }
}

/** The emoji of each kind of level, so a row of level tabs reads the same for every level. A hive that names its own
 *  (its name in hive.md starts or ends with one: `🧠 Example Lab`) keeps that one instead of the hive default. */
export const LEVEL_EMOJI = { project: '🔬', flowie: '👤', hive: '🐝', repo: '📦', other: '📁' } as const

// One emoji: a flag, a keycap, or a pictograph with its variation selector, skin tone and ZWJ joins (👩‍🔬).
const EMOJI = /(?:\p{Regional_Indicator}{2}|[#*0-9]️?⃣|\p{Extended_Pictographic}️?\p{Emoji_Modifier}?(?:‍\p{Extended_Pictographic}️?\p{Emoji_Modifier}?)*)/u.source
const LEADING_EMOJI = new RegExp(`^(${EMOJI})\\s*`, 'u')
const TRAILING_EMOJI = new RegExp(`\\s*(${EMOJI})$`, 'u')

/** A name split into the emoji it starts or ends with and the name without it; `emoji` is null when it has none. */
export function splitEmoji(raw: string): { emoji: string | null; name: string } {
  const text = raw.trim()
  const match = LEADING_EMOJI.exec(text) ?? TRAILING_EMOJI.exec(text)
  if (!match) return { emoji: null, name: text }
  const name = (match.index === 0 ? text.slice(match[0].length) : text.slice(0, match.index)).trim()
  return { emoji: match[1]!, name: name || text }
}

/** A level as people read it, in two parts: its emoji (its own, or its kind's) and its name, which is the label.
 *  `name` overrides the name the level has here (a summary from the server names its hive itself). */
export function levelParts(level: string, hives: { key: string; name: string }[] = [], name?: string): { emoji: string; name: string } {
  const kind = level === 'project' ? 'project' : level === 'flowie' ? 'flowie'
    : level === 'hive' || level.startsWith('hive:') ? 'hive' : level.startsWith('repo:') ? 'repo' : 'other'
  const raw = name ?? (kind === 'project' ? 'Project' : kind === 'flowie' ? 'flowie'
    : kind === 'hive' ? hives.find(h => `hive:${h.key}` === level)?.name ?? (level.startsWith('hive:') ? level.slice(5) : level)
      : kind === 'repo' ? level.slice(5) : level)
  const split = splitEmoji(raw)
  return { emoji: split.emoji ?? LEVEL_EMOJI[kind], name: split.name }
}

/** A level key as people read it: `hive:example-lab` → the hive's name, without its emoji (LevelLabel draws that). */
export function levelName(level: string, hives: { key: string; name: string }[] = []): string {
  return levelParts(level, hives).name
}
