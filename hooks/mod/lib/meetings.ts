// Meetings as the band and the live-meeting pane read them (skills/phase-meeting): the meetings/ folders of every
// level, how many items wait to be reported at the next meeting, and a running meeting's agenda, notes, new tasks and
// decisions. Pure, or reading through an NfIo: the mod reads meeting and task files, never writes them.
import type { NfCard, NfLiveMeetingView, NfLiveRecording, NfMeeting, NfMeetingVoice, NfTaskLevel, NfTaskView, NfVoiceProposal } from '../../../types'
import { asList, asString, parseYamlSubset, splitFrontmatter } from './frontmatter'
import type { NfIo } from './io'
import { isoDate } from './memory'
import { dirname, join, toSlash } from './paths'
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

/**
 * One line of a level's meetings/tensions.md, its one list of tensions (phase-meeting → Tensions: one list), read as
 * meeting_tensions.py writes it: `- [ ] text — @handle YYYY-MM-DD [project:id] [meeting:stem] [series:slug] [draft]`.
 */
export type TensionEntry = { text: string; by: string | null; date: string | null; done: boolean; draft: boolean; meeting: string | null; series: string | null }

const TENSION_LINE = /^\s*[-*+]\s+\[([ xX])\]\s*(.*?)\s*$/
const TENSION_TAG = /\s*\[(draft|(?:project|meeting|series):[^\]\s]{1,120})\]\s*$/
const TENSION_AUTHOR = /\s+[—–-]\s*@([A-Za-z0-9][\w.-]*)(?:\s+(\d{4}-\d{2}-\d{2}))?\s*$/
const TENSION_OUTCOME = /\s+(?:→|->)\s+(.*?)\s*$/
const STEM = /^[A-Za-z0-9][\w.-]{0,120}$/

/** A line of tensions.md as an entry, or null when it is not one (a heading, a paragraph). */
export const parseTension = (line: string): TensionEntry | null => {
  const m = TENSION_LINE.exec(line)
  if (m === null) return null
  const done = m[1] !== ' '
  let body = m[2] ?? ''
  const outcome = done ? TENSION_OUTCOME.exec(body) : null
  if (outcome !== null) body = body.slice(0, outcome.index)
  const entry: TensionEntry = { text: '', by: null, date: null, done, draft: false, meeting: null, series: null }
  // The tags close the line, read from the end; the last of a kind counts, as in the script.
  for (let tag = TENSION_TAG.exec(body); tag !== null; tag = TENSION_TAG.exec(body)) {
    body = body.slice(0, tag.index)
    const said = tag[1] ?? ''
    const colon = said.indexOf(':')
    const key = colon < 0 ? said : said.slice(0, colon)
    const value = colon < 0 ? '' : said.slice(colon + 1)
    if (key === 'draft') entry.draft = true
    else if (key === 'meeting') entry.meeting ??= value
    else if (key === 'series') entry.series ??= value
  }
  const author = TENSION_AUTHOR.exec(body)
  if (author !== null) {
    entry.by = author[1] ?? null
    entry.date = author[2] ?? null
    body = body.slice(0, author.index)
  }
  entry.text = body.trim()
  return entry.text === '' ? null : entry
}

/** A meeting file that is closed or cancelled: when it started and its series (`template:`). */
export type LeftMeeting = { start: string; series: string | null }

/** The facts of a meeting a tension can go to: its file's stem, `template:` and `date:` (YYYY-MM-DDTHH:MM…). */
export type TensionTarget = { slug: string; template: string | null; date: string }

/**
 * The open, unparked tensions for one meeting, as meeting_tensions.py assigns them as far as the mod can tell without
 * the series' dates: those named for it (`[meeting:]`); those named for a meeting that was closed or cancelled
 * without their outcome (`left`), when it began before this one and was of this series or of none; this series'
 * (`[series:]`) and the untargeted ones, raised by its day. The band names only the next meeting, which is where
 * the untargeted and the series' ones go.
 */
export const tensionsFor = (text: string | null, meeting: TensionTarget, left: ReadonlyMap<string, LeftMeeting>): TensionEntry[] => {
  const day = meeting.date.slice(0, 10)
  const raisedBy = (entry: TensionEntry): boolean => day === '' || (entry.date ?? '') <= day
  const out: TensionEntry[] = []
  for (const line of (text ?? '').split(/\r?\n/)) {
    const entry = parseTension(line)
    if (entry === null || entry.done || entry.draft) continue
    let here: boolean
    if (entry.meeting !== null) {
      const gone = entry.meeting === meeting.slug ? undefined : left.get(entry.meeting)
      const series = entry.series ?? gone?.series ?? null
      here = entry.meeting === meeting.slug || (gone !== undefined && gone.start < meeting.date && (series === null || series === meeting.template))
    } else here = (entry.series === null || entry.series === meeting.template) && raisedBy(entry)
    if (here) out.push(entry)
  }
  return out
}

const isLeft = (fm: Record<string, unknown>): boolean => {
  const said = (value: unknown): string => (value === undefined || value === null ? '' : String(value).trim())
  return said(fm.closed) !== '' || !['', 'false'].includes(said(fm.cancelled))
}

/** A meeting's open tensions from its level's tensions.md (`dir`: the meetings/ folder both files sit in). */
export const meetingTensions = async (io: NfIo, dir: string, meeting: TensionTarget): Promise<TensionEntry[]> => {
  const text = await io.read(join(dir, 'tensions.md'))
  const left = new Map<string, LeftMeeting>()
  for (const line of (text ?? '').split(/\r?\n/)) {
    const entry = parseTension(line)
    const named = entry === null || entry.done || entry.draft ? null : entry.meeting
    if (named === null || named === meeting.slug || left.has(named) || !STEM.test(named)) continue
    const { block } = splitFrontmatter((await io.read(join(dir, `${named}.md`))) ?? '')
    const fm = block === null ? null : parseYamlSubset(block)
    if (fm !== null && isLeft(fm)) left.set(named, { start: asString(fm.date) ?? '', series: asString(fm.template) })
  }
  return tensionsFor(text, meeting, left)
}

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
 * N to report at a meeting: its Updates (reportTasks, read from the local boards) plus its open tensions from
 * meetings/tensions.md at its level (meetingTensions; `dir`: the meetings/ folder the file sits in).
 */
export const countToReport = async (io: NfIo, root: string, home: string | null, meeting: NfMeeting, dir: string, nowMs: number): Promise<number> => {
  const view = await loadTaskView(io, root, home, isoDate(nowMs))
  const handle = home === null ? null : flowieHandle(await io.read(join(home, '.neuroflow/user.yaml')))
  const from = reportFrom(await io.read(join(dir, 'config.json')), meeting.template ?? null)
  const tensions = await meetingTensions(io, dir, { slug: meeting.slug, template: meeting.template ?? null, date: meeting.date })
  return reportTasks(view, meeting, handle, from).length + tensions.length
}

// ── a running meeting (--live) ────────────────────────────────────────────────────────────────

/** A running meeting as the nf-meeting pane draws it, read from its file and its level's tensions.md (types → NfLiveMeetingView). */
export type LiveMeeting = NfLiveMeetingView

const bullet = (line: string): string | null => /^\s*[-*]\s+(?!\[[ xX]\]\s)(.+)$/.exec(line)?.[1]?.trim() ?? /^\s*[-*]\s+\[[ xX]\]\s+(.+)$/.exec(line)?.[1]?.trim() ?? null

/** An agenda line or a tension without its `— @handle …` ending: the same tension, however it was written down. */
const tensionKey = (text: string): string => text.replace(/\s+[—–-]\s*@[\w.-]+.*$/, '').trim().toLowerCase()

/**
 * A meeting file as the live pane needs it (phase-meeting → Meeting file format, --live), with `tensions`: its open
 * tensions from the level's tensions.md (meetingTensions), after the agenda's own; one raised on the meeting's day is
 * new.
 */
export const parseLiveMeeting = (text: string, slug: string, tensions: readonly TensionEntry[] = []): LiveMeeting => {
  const { block, body } = splitFrontmatter(text)
  const fm = block === null ? {} : parseYamlSubset(block)
  const day = (asString(fm.date) ?? '').slice(0, 10)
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
  // A tension is listed once: the agenda's, then the level's list, then a `t:` note the list does not hold (an older
  // meeting's, or one noted without the script).
  const seen = new Set(out.tensions.map(item => tensionKey(item.text)))
  const listed = tensions.map(entry => ({ text: entry.by === null ? entry.text : `${entry.text} — @${entry.by}`, isNew: day !== '' && entry.date === day }))
  for (const item of [...listed, ...added.map(text => ({ text, isNew: true }))]) {
    if (seen.has(tensionKey(item.text))) continue
    seen.add(tensionKey(item.text))
    out.tensions.push(item)
  }
  return out
}

/** The live pane's view of a meeting file, its tensions read from the level's tensions.md beside it; null when the file is gone. */
export const readLiveMeeting = async (io: NfIo, file: string, slug: string): Promise<LiveMeeting | null> => {
  const text = await io.read(file)
  if (text === null) return null
  const { block } = splitFrontmatter(text)
  const fm = block === null ? {} : parseYamlSubset(block)
  const tensions = await meetingTensions(io, dirname(file), { slug, template: asString(fm.template), date: asString(fm.date) ?? '' }).catch(() => [])
  return parseLiveMeeting(text, slug, tensions)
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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

/** A terminal meeting recording's folder, relative to the home folder (meeting_audio.py, meeting_live.py). */
export const voiceFolder = (session: string): string[] => ['.neuroflow', 'app', 'audio', session]

/**
 * A terminal meeting recording as the pane shows it, from the extractor's view.json (meeting_live.py write_view) and
 * the recorder's heartbeat (null when it is not recording); null when the view is missing or not JSON.
 */
export const parseMeetingVoice = (viewText: string | null, session: string, recorder: NfLiveRecording | null, mtime: number): NfMeetingVoice | null => {
  let raw: unknown = null
  if (viewText !== null) {
    try {
      raw = JSON.parse(viewText)
    } catch {
      raw = null
    }
  }
  if (!isRecord(raw) && recorder === null) return null
  const view = isRecord(raw) ? raw : {}
  const pending: NfVoiceProposal[] = (Array.isArray(view['pending']) ? view['pending'] : []).filter(isRecord).flatMap(p => {
    const id = str(p['id'])
    const kind = str(p['kind'])
    return id === null || kind === null
      ? []
      : [{ id, kind, text: str(p['text']) ?? (kind === 'next' ? (str(p['of']) ?? '') : ''), owner: str(p['owner']), due: str(p['due']), final: p['final'] === true, missing: p['missing'] === 'text' }]
  })
  return {
    session,
    recording: recorder !== null && recorder.session === session,
    elapsed: recorder !== null && recorder.session === session ? recorder.elapsed : 0,
    last: recorder !== null && recorder.session === session ? recorder.last : '',
    ended: view['ended'] === true,
    stop: str(view['stop']),
    stopText: str(view['stop_text']),
    heard: (Array.isArray(view['voices']) ? view['voices'] : []).filter(isRecord).flatMap(v => {
      const who = str(v['name']) ?? (str(v['handle']) !== null ? `@${String(v['handle'])}` : null)
      return who === null ? [] : [v['how'] === 'answered' ? `${who}?` : who]
    }),
    digest: (Array.isArray(view['digest']) ? view['digest'] : []).filter(isRecord).flatMap(d => (str(d['text']) === null ? [] : [String(d['text'])])),
    pending,
    ask: (Array.isArray(view['ask']) ? view['ask'] : []).filter(isRecord).flatMap(a => (str(a['label']) === null ? [] : [{ label: String(a['label']), sample: str(a['sample']) ?? '' }])),
    mtime,
  }
}

/** One waiting proposal as the pane writes it: `task: text → @owner due:…`, marked when found after the meeting. */
export const proposalWords = (p: NfVoiceProposal): string => {
  const kind = p.kind === 'next' ? 'next item' : p.kind
  const text = p.missing ? '(what should it say?)' : p.text
  const who = p.kind === 'task' ? (p.owner ? ` → @${p.owner}` : ' → owner?') : ''
  const due = p.due ? ` due:${p.due}` : ''
  return `${kind}${p.final ? ' (after the meeting)' : ''}: ${text}${who}${due}`
}

/** The command `resolved` puts in the prompt for the tension under discussion: a decision note the person finishes. */
export const resolvedNote = (tension: string): string => `d: ${tension.replace(/\s+—\s+@[\w.-]+.*$/, '').trim()} — `
