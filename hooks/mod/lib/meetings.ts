// Meetings as the band and the live-meeting pane read them (skills/phase-meeting): the meetings/ folders of every
// level, how many items wait to be reported at the next meeting, and a running meeting's agenda, notes, new tasks and
// decisions. Pure, or reading through an NfIo: the mod reads meeting and task files, never writes them.
import type { NfCard, NfLiveMeetingView, NfMeeting, NfTaskLevel, NfTaskView } from '../../../types'
import { asList, asString, parseYamlSubset, splitFrontmatter } from './frontmatter'
import type { NfIo } from './io'
import { isoDate } from './memory'
import { join, toSlash } from './paths'
import { loadTaskView } from './tasks'

/** One meetings/ folder: the project's, the flowie's or a hive clone's (phase-meeting → Meeting levels). */
export type MeetingDir = { dir: string; level: NfMeeting['level']; hive: string | null }

/** The meetings/ folders of every level: the project's (when there is one), the flowie's, each hive clone's. */
export const meetingDirs = async (io: NfIo, nfDir: string | null, home: string | null): Promise<MeetingDir[]> => {
  const dirs: MeetingDir[] = nfDir === null ? [] : [{ dir: join(nfDir, 'meetings'), level: 'project', hive: null }]
  if (home === null) return dirs
  const base = join(toSlash(home), '.neuroflow')
  dirs.push({ dir: join(base, 'flowie/meetings'), level: 'flowie', hive: null })
  for (const entry of await io.list(join(base, 'hives'))) dirs.push({ dir: join(base, 'hives', entry.name, 'meetings'), level: 'hive', hive: entry.name })
  return dirs
}

/** The open entries of a meetings/tensions.md (`- [ ] …`, phase-meeting → --tension). */
export const openTensions = (text: string | null): number => (text ?? '').split(/\r?\n/).filter(line => /^\s*-\s\[\s\]\s/.test(line)).length

/** A recurring template's `report_from` (phase-meeting → Recurring meeting templates), or null when it names none. */
export const reportFrom = (configJson: string | null, template: string | null): string[] | null => {
  if (configJson === null || template === null) return null
  try {
    const parsed = JSON.parse(configJson) as { recurring?: { slug?: unknown; report_from?: unknown }[] }
    const entry = (parsed.recurring ?? []).find(item => item.slug === template)
    const levels = Array.isArray(entry?.report_from) ? entry.report_from.filter((level): level is string => typeof level === 'string') : null
    return levels === null || levels.length === 0 ? null : levels
  } catch {
    return null
  }
}

const inMeeting = (level: NfTaskLevel): NfCard[] => level.board.columns.find(column => column.id === 'meeting')?.cards ?? []

/**
 * The tasks a meeting's Updates come from (phase-meeting → --prepare, step 3): the `meeting` column of — for a project
 * meeting, the project and the hive tasks of this project's card; for a flowie meeting (a 1:1), the flowie and the
 * person's own tasks (`owner` = their handle) in the hives and the project; for a hive meeting, that hive. A template's
 * `report_from` replaces those levels. A flowie pointer and its hive task count once.
 */
export const reportTasks = (view: NfTaskView, meeting: Pick<NfMeeting, 'level' | 'hive'>, handle: string | null, from: readonly string[] | null): string[] => {
  const sources = new Set(from ?? (meeting.level === 'project' ? ['project', 'hive'] : meeting.level === 'flowie' ? ['flowie', 'hive', 'project'] : ['hive']))
  const own = (card: NfCard): boolean => handle !== null && card.owner === handle
  const keys = new Set<string>()
  for (const level of view.levels) {
    if (level.kind === 'remote' || !sources.has(level.kind)) continue
    for (const card of inMeeting(level)) {
      const counts =
        level.kind === 'hive'
          ? meeting.level === 'hive'
            ? level.name === meeting.hive
            : meeting.level === 'project'
              ? card.isMine
              : own(card) || (from !== null && card.isMine)
          : level.kind === 'project'
            ? meeting.level !== 'flowie' || from !== null || own(card)
            : true
      if (!counts) continue
      // A pointer is its hive task: one key for both.
      keys.add(card.team ? `hive:${card.team.folder.toLowerCase()}/${card.team.slug}` : level.kind === 'hive' ? `hive:${level.name.toLowerCase()}/${card.slug}` : `${level.kind}:${card.slug}`)
    }
  }
  return [...keys]
}

/** The meeting the band names: the first not closed that starts within a day (or began up to 15 minutes ago). */
export const isNextMeeting = (meeting: NfMeeting): boolean => !meeting.closed && meeting.startsIn >= -15 && meeting.startsIn <= 24 * 60

/** `flowie_handle` in ~/.neuroflow/user.yaml (neuroflow-core → Personal layer), or null. */
export const flowieHandle = (userYaml: string | null): string | null =>
  /^flowie_handle\s*:\s*["']?([\w.-]+)["']?\s*(?:#.*)?$/m.exec(userYaml ?? '')?.[1] ?? null

/**
 * N to report at a meeting: its Updates (reportTasks, read from the local boards) plus the open entries of
 * meetings/tensions.md at its level (`dir`: the meetings/ folder the file sits in).
 */
export const countToReport = async (io: NfIo, root: string, home: string | null, meeting: NfMeeting, dir: string, nowMs: number): Promise<number> => {
  const view = await loadTaskView(io, root, home, isoDate(nowMs))
  const handle = home === null ? null : flowieHandle(await io.read(join(home, '.neuroflow/user.yaml')))
  const from = reportFrom(await io.read(join(dir, 'config.json')), meeting.template ?? null)
  return reportTasks(view, meeting, handle, from).length + openTensions(await io.read(join(dir, 'tensions.md')))
}

// ── a running meeting (--live) ────────────────────────────────────────────────────────────────

/** A running meeting as the nf-meeting pane draws it, read from the meeting file alone (types → NfLiveMeetingView). */
export type LiveMeeting = NfLiveMeetingView

const bullet = (line: string): string | null => /^\s*[-*]\s+(?!\[[ xX]\]\s)(.+)$/.exec(line)?.[1]?.trim() ?? /^\s*[-*]\s+\[[ xX]\]\s+(.+)$/.exec(line)?.[1]?.trim() ?? null

/** A meeting file as the live pane needs it (phase-meeting → Meeting file format, --live). */
export const parseLiveMeeting = (text: string, slug: string): LiveMeeting => {
  const { block, body } = splitFrontmatter(text)
  const fm = block === null ? {} : parseYamlSubset(block)
  const out: LiveMeeting = { title: asString(fm.title) ?? slug, updates: [], tensions: [], newTasks: asList(fm.linked_tasks).filter(item => item.trim() !== ''), decisions: [], position: 0, notes: 0 }
  const added: string[] = []
  let section = ''
  let sub = ''
  for (const line of body.split(/\r?\n/)) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line)
    if (h2 !== null) {
      section = (h2[1] ?? '').toLowerCase()
      sub = ''
      continue
    }
    const h3 = /^###\s+(.+?)\s*$/.exec(line)
    if (h3 !== null) {
      sub = (h3[1] ?? '').toLowerCase()
      continue
    }
    if (section === 'agenda') {
      const item = bullet(line)
      if (item !== null && sub === 'updates') out.updates.push(item)
      if (item !== null && sub === 'tensions') out.tensions.push({ text: item, isNew: false })
    } else if (section === 'notes') {
      const note = /^\[\d{1,2}:\d{2}\]\s+(.*)$/.exec(line)?.[1]?.trim()
      if (note === undefined) continue
      out.notes += 1
      if (/^next\s*[.!]?$/i.test(note)) out.position += 1
      const tension = /^t:\s*(.+)$/i.exec(note)?.[1]?.trim()
      if (tension !== undefined) added.push(tension)
      const decision = /^d:\s*(.+)$/i.exec(note)?.[1]?.trim()
      if (decision !== undefined && !out.decisions.includes(decision)) out.decisions.push(decision)
    } else if (section === 'decisions') {
      const item = bullet(line)
      if (item !== null && !out.decisions.includes(item)) out.decisions.push(item)
    }
  }
  // A `t:` copied into the agenda at `done` is there already.
  for (const text of added) if (!out.tensions.some(item => item.text === text)) out.tensions.push({ text, isNew: true })
  return out
}

/** An agenda item's state: the one under discussion (▸ now), one passed (● reported), one to come (○ not yet). */
export type ItemState = { glyph: '▸' | '●' | '○'; word: 'now' | 'reported' | 'not yet' }

/** The state of agenda item `index` (updates first, then tensions) when `position` items have been passed. */
export const itemState = (index: number, position: number): ItemState =>
  index < position ? { glyph: '●', word: 'reported' } : index === position ? { glyph: '▸', word: 'now' } : { glyph: '○', word: 'not yet' }

/** The tension under discussion, or null while the updates run or once the agenda is through. */
export const currentTension = (meeting: LiveMeeting): string | null => meeting.tensions[meeting.position - meeting.updates.length]?.text ?? null

/** `12 min`, `1 h 05 min`: how long the meeting has run. */
export const elapsed = (fromMs: number, nowMs: number): string => {
  const minutes = Math.max(0, Math.floor((nowMs - fromMs) / 60_000))
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

/**
 * The rows of a section, at most `max`, around the item under discussion: what is cut is counted (`+N more`). `first`
 * is the agenda index of the section's first item (0 for updates, the number of updates for tensions).
 */
export const sectionWindow = <T>(items: readonly T[], first: number, position: number, max: number): { shown: { item: T; index: number }[]; before: number; after: number } => {
  const indexed = items.map((item, at) => ({ item, index: first + at }))
  if (items.length <= max) return { shown: indexed, before: 0, after: 0 }
  const here = Math.min(Math.max(position - first, 0), items.length - 1)
  const start = Math.max(0, Math.min(here - Math.floor((max - 1) / 2), items.length - max))
  return { shown: indexed.slice(start, start + max), before: start, after: items.length - start - max }
}

/**
 * The meeting file `/neuroflow:meeting --live <slug>` names: `{slug}.md` in the project's, the flowie's or a hive's
 * meetings/ folder, else the newest `…-{slug}.md` there (a slug given without its date).
 */
export const findMeetingFile = async (io: NfIo, dirs: readonly MeetingDir[], slug: string): Promise<{ file: string; level: NfMeeting['level']; slug: string } | null> => {
  const wanted = slug.replace(/\.md$/i, '')
  if (!/^[\w.-]+$/.test(wanted)) return null
  let best: { file: string; level: NfMeeting['level']; slug: string } | null = null
  for (const { dir, level } of dirs) {
    for (const entry of await io.list(dir)) {
      if (entry.isDir || !entry.name.endsWith('.md')) continue
      const name = entry.name.replace(/\.md$/, '')
      if (name === wanted) return { file: join(dir, entry.name), level, slug: name }
      if (name.endsWith(`-${wanted}`) && (best === null || name > best.slug)) best = { file: join(dir, entry.name), level, slug: name }
    }
  }
  return best
}

/** The command `resolved` puts in the prompt for the tension under discussion: a decision note the person finishes. */
export const resolvedNote = (tension: string): string => `d: ${tension.replace(/\s+—\s+@[\w.-]+.*$/, '').trim()} — `
