// The task boards, read exactly as commands/tasks.md defines them: one file per task at
// tasks/{column}/{slug}.md, the folder is the column, columns from tasks/config.json or the defaults.
// Three levels share the format (commands/tasks.md → Levels): the project's .neuroflow/tasks/, the
// person's flowie and every hive clone. The mod only reads them, from the local clones as they are:
// it never pulls, writes or moves a task file. A flowie task file with `ref: hive:{org}/{repo}#{slug}` is a pointer
// (commands/tasks.md → Pointer tasks): its card is the hive task's, read from that hive's local clone.
import type { NfBoard, NfCard, NfTaskLevel, NfTaskView } from '../../../types'
import { asList, asString, parseYamlSubset, splitFrontmatter } from './frontmatter'
import type { NfIo } from './io'
import { dirname, isWindowsPath, join, resolveFrom, toSlash } from './paths'
import { loadPending, pendingSlugs } from './workbench'

export type Column = { id: string; label: string; archive: boolean }

export const DEFAULT_COLUMNS: readonly Column[] = ['inbox', 'ready', 'active', 'review', 'meeting', 'done', 'archive'].map(id => ({
  id,
  label: id,
  archive: id === 'archive',
}))

/** Columns from tasks/config.json (`columns[].id`, `label`, `archive`), else the defaults. */
export const columnsFromConfig = (configJson: string | null): readonly Column[] => {
  if (configJson === null) return DEFAULT_COLUMNS
  try {
    const parsed = JSON.parse(configJson) as { columns?: { id?: unknown; label?: unknown; archive?: unknown }[] }
    const columns = (parsed.columns ?? [])
      .filter(column => typeof column.id === 'string' && column.id !== '')
      .map(column => ({ id: String(column.id), label: typeof column.label === 'string' ? column.label : String(column.id), archive: column.archive === true }))
    return columns.length > 0 ? columns : DEFAULT_COLUMNS
  } catch {
    return DEFAULT_COLUMNS
  }
}

/** Done and archive columns are counted, never drawn or read card by card. */
const isClosed = (column: Column): boolean => column.id === 'done' || column.archive

/** One task file as a card; `today` is YYYY-MM-DD. Legacy keys (assignee, responsible) read as owner. */
export const parseTask = (text: string, slug: string, today: string, isDone: boolean): NfCard => {
  const { block } = splitFrontmatter(text)
  const fm = block === null ? {} : parseYamlSubset(block)
  const due = asString(fm.due)
  const owner = asString(fm.owner) ?? asString(fm.assignee) ?? asString(fm.responsible) ?? asList(fm.owner)[0] ?? null
  return {
    slug,
    title: asString(fm.title) ?? slug,
    owner,
    due: due !== null && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
    overdue: !isDone && due !== null && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < today,
    project: asString(fm.project)?.trim() || null,
    isMine: false,
  }
}

/** This project's cards first, then overdue ones, then by due date (undated last). */
export const byPriority = (a: NfCard, b: NfCard): number =>
  Number(b.isMine) - Number(a.isMine) || Number(b.overdue) - Number(a.overdue) || (a.due ?? '9999').localeCompare(b.due ?? '9999')

/**
 * The board as the Rendering rules say: board order, this project's and overdue cards first, done/archive counted not
 * drawn. Each column keeps every open card: the views show five at a time (lib/layout.ts → BOARD_PAGE) and page on.
 */
export const buildBoard = (columns: readonly Column[], cards: Readonly<Record<string, NfCard[]>>): NfBoard => {
  const drawn = columns.filter(column => !isClosed(column))
  const done = (cards.done ?? []).length
  const archived = columns.filter(column => column.archive).reduce((sum, column) => sum + (cards[column.id] ?? []).length, 0)
  return {
    columns: drawn
      .map(column => {
        const list = [...(cards[column.id] ?? [])].sort(byPriority)
        return { id: column.id, label: column.label, cards: list, total: list.length }
      })
      .filter(column => column.total > 0 || column.id === 'inbox' || column.id === 'active'),
    openColumns: drawn.map(column => column.id),
    done,
    archived,
  }
}

/** A card as one text line: `⚠ rerun-ica @li due 08-20`; `↻` when a workbench change waits for it. */
export const cardLine = (card: NfCard): string =>
  `${card.web ? '↻ ' : ''}${card.overdue ? '⚠ ' : ''}${card.title}${card.owner ? ` @${card.owner}` : ''}${card.due ? ` due ${card.due.slice(5)}` : ''}`

/** The mark of this project's cards on flowie and hive boards (the prose's rendering rules use the same). */
export const MINE = '◆'

/** The mark of a team task on the flowie board: a pointer to a hive task (commands/tasks.md → Pointer tasks). */
export const TEAM = '⬡'

/**
 * A card as the board and the dashboard draw it at its level: this project's cards marked on flowie and hive boards,
 * and a pointer to a team task marked `⬡`.
 */
export const levelCardLine = (card: NfCard, kind: NfTaskLevel['kind']): string =>
  `${card.isMine && kind !== 'project' && kind !== 'remote' ? `${MINE} ` : ''}${card.team ? `${TEAM} ` : ''}${cardLine(card)}`

// ── pointer tasks ─────────────────────────────────────────────────────────────────────────────

/** `ref: hive:{org}/{repo}#{slug}` as tasks.py reads it (REF_RE there). */
const REF = /^hive:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([a-z0-9][a-z0-9-]*)$/

/** The hive (`org/repo`) and the hive task's slug a pointer task names, or null for an ordinary task. */
export const parseRef = (text: string): { hive: string; slug: string } | null => {
  const { block } = splitFrontmatter(text)
  if (block === null) return null
  const match = REF.exec((asString(parseYamlSubset(block).ref) ?? '').trim())
  return match === null ? null : { hive: match[1] ?? '', slug: match[2] ?? '' }
}

/** A hive clone under ~/.neuroflow/hives/: its folder name, path, and `org/repo` from its origin (null when unknown). */
export type HiveClone = { name: string; dir: string; repo: string | null }

/** Every hive clone of this machine, each with the `org/repo` its origin names (projects.py → hive_levels). */
export const hiveClones = async (io: NfIo, home: string): Promise<HiveClone[]> => {
  const base = join(toSlash(home), '.neuroflow/hives')
  const clones: HiveClone[] = []
  for (const entry of await io.list(base)) {
    const dir = join(base, entry.name)
    const config = await gitConfigAt(io, dir)
    const remote = config === null ? null : originUrl(config)
    const key = remote === null ? null : repoKey(remote)
    clones.push({ name: entry.name, dir, repo: key === null ? null : key.split('/').slice(1).join('/') })
  }
  return clones
}

/** The clone a pointer's `org/repo` names: by its origin, else a folder named `{org}-{repo}` or `{repo}` (projects.py → hive_for_ref). */
export const hiveForRef = (clones: readonly HiveClone[], orgRepo: string): HiveClone | null => {
  const target = orgRepo.trim().replace(/^\/+|\/+$/g, '').toLowerCase()
  const byOrigin = clones.find(clone => clone.repo !== null && clone.repo.toLowerCase() === target)
  if (byOrigin !== undefined) return byOrigin
  const names = new Set([target.replace('/', '-'), target.split('/').pop() ?? target])
  return clones.find(clone => names.has(clone.name.toLowerCase())) ?? null
}

/**
 * A pointer read from its hive task (tasks.py → resolve): `ok` with the hive task's column and text, `closed` when it
 * is in `done` or an archive column, `unresolved` when the hive is not cloned here, `dangling` when the task is gone.
 */
export type Resolved =
  | { state: 'ok'; clone: HiveClone; column: string; text: string }
  | { state: 'closed'; clone: HiveClone; column: string; text: string }
  | { state: 'unresolved'; clone: null }
  | { state: 'dangling'; clone: HiveClone }

export const resolvePointer = async (io: NfIo, clones: readonly HiveClone[], ref: { hive: string; slug: string }): Promise<Resolved> => {
  const clone = hiveForRef(clones, ref.hive)
  if (clone === null) return { state: 'unresolved', clone: null }
  const tasks = join(clone.dir, 'tasks')
  const closed = new Set(columnsFromConfig(await io.read(join(tasks, 'config.json'))).filter(isClosed).map(column => column.id))
  for (const folder of await io.list(tasks)) {
    if (!folder.isDir) continue
    const text = await io.read(join(tasks, folder.name, `${ref.slug}.md`))
    if (text === null) continue
    return { state: closed.has(folder.name) || folder.name === 'done' || folder.name === 'archive' ? 'closed' : 'ok', clone, column: folder.name, text }
  }
  return { state: 'dangling', clone }
}

// ── levels ────────────────────────────────────────────────────────────────────────────────────

export type LevelRef = { id: string; kind: NfTaskLevel['kind']; name: string; dir: string }

const unquote = (raw: string): string => raw.trim().replace(/^(["'])(.*)\1$/, '$2')

/** The hive folder an entry of user.yaml's `hives:` names: `org/repo` → `org-repo`; with `local:`, its last folder. */
export const hiveFolderOf = (entry: { repo: string | null; local: string | null }): string | null => {
  if (entry.local) {
    const parts = toSlash(entry.local.trim()).split('/').filter(Boolean)
    return parts[parts.length - 1] ?? null
  }
  if (!entry.repo) return null
  const path = entry.repo
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\//i, '')
    .replace(/^[\w.-]+@[\w.-]+:/, '')
    .replace(/\.git$/i, '')
  const parts = path.split('/').filter(Boolean)
  if (parts.length === 0) return null
  return parts.length === 1 ? (parts[0] ?? null) : `${parts[parts.length - 2]}-${parts[parts.length - 1]}`
}

/** The hives `hives:` lists in ~/.neuroflow/user.yaml (neuroflow-core → Personal layer), as folder names in its order. */
export const userHives = (userYaml: string | null): string[] => {
  if (userYaml === null) return []
  const lines = userYaml.replace(/\r\n/g, '\n').split('\n')
  const at = lines.findIndex(line => /^hives\s*:/.test(line))
  if (at < 0) return []
  const entries: { repo: string | null; local: string | null }[] = []
  const rest = (lines[at] ?? '').replace(/^hives\s*:/, '').replace(/\s+#.*$/, '').trim()
  if (rest !== '') {
    for (const part of rest.replace(/^\[/, '').replace(/\]$/, '').split(',')) {
      const value = unquote(part)
      if (value !== '') entries.push({ repo: value, local: null })
    }
  } else {
    let current: { repo: string | null; local: string | null } | null = null
    for (const line of lines.slice(at + 1)) {
      if (line.trim() === '' || line.trim().startsWith('#')) continue
      if (!/^\s/.test(line) && !line.startsWith('-')) break
      const item = /^\s*-\s*(.*)$/.exec(line)
      const body = (item === null ? line : (item[1] ?? '')).replace(/\s+#.*$/, '').trim()
      if (item !== null) {
        current = { repo: null, local: null }
        entries.push(current)
      }
      if (current === null) continue
      const pair = /^(repo|local)\s*:\s*(.*)$/.exec(body)
      if (pair === null) {
        // A bare entry is the `org/repo` string; another key of a map entry is not the contract's, and is skipped.
        if (item !== null && body !== '' && !/^[\w-]+\s*:(?!\/\/)/.test(body)) current.repo = unquote(body)
      } else if (pair[1] === 'local') current.local = unquote(pair[2] ?? '') || null
      else current.repo = unquote(pair[2] ?? '') || null
    }
  }
  return entries.map(hiveFolderOf).filter((name): name is string => name !== null)
}

/** Hive folders in board order: the ones user.yaml lists first, in its order, then the others alphabetically. */
export const orderHives = (folders: readonly string[], listed: readonly string[]): string[] => {
  const first: string[] = []
  for (const name of listed) {
    const folder = folders.find(item => item.toLowerCase() === name.toLowerCase())
    if (folder !== undefined && !first.includes(folder)) first.push(folder)
  }
  const others = folders.filter(folder => !first.includes(folder)).sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0))
  return [...first, ...others]
}

/** The levels to read, in board order: project, flowie (with a tasks/ folder), every hive clone with tasks/. */
export const taskLevels = async (io: NfIo, root: string, home: string | null): Promise<LevelRef[]> => {
  const refs: LevelRef[] = [{ id: 'project', kind: 'project', name: 'project', dir: join(root, '.neuroflow') }]
  if (home === null) return refs
  const base = join(toSlash(home), '.neuroflow')
  if (await io.exists(join(base, 'flowie/tasks'))) refs.push({ id: 'flowie', kind: 'flowie', name: 'flowie', dir: join(base, 'flowie') })
  // Any entry with a tasks/ folder: a clone may be a symbolic link, which $.fs.list does not call a folder.
  const folders: string[] = []
  for (const entry of await io.list(join(base, 'hives'))) {
    if (await io.exists(join(base, 'hives', entry.name, 'tasks'))) folders.push(entry.name)
  }
  for (const name of orderHives(folders, userHives(await io.read(join(base, 'user.yaml'))))) {
    refs.push({ id: `hive:${name}`, kind: 'hive', name, dir: join(base, 'hives', name) })
  }
  return refs
}

/**
 * The column of a legacy flat task file (`tasks/{id}-{slug}.md`): the one its `status` names — `archived` is the
 * archive column, `done` the done column, whatever a board's config calls them. A closed status never lands in an
 * open column: on a board with no closed column for it, null (counted as done, not drawn). Any other status the
 * board lacks reads as its first open column.
 */
export const legacyColumn = (status: string | null, columns: readonly Column[]): Column | null => {
  const id = (status ?? '').trim().toLowerCase()
  const named = columns.find(column => column.id.toLowerCase() === id)
  if (named !== undefined) return named
  const archive = columns.find(column => column.archive)
  const done = columns.find(column => column.id === 'done')
  if (id === 'archived' || id === 'archive') return archive ?? done ?? null
  if (id === 'done') return done ?? archive ?? null
  return columns.find(column => !isClosed(column)) ?? columns[0] ?? null
}

/**
 * Reads one level's board: open cards parsed, done and archive counted (their files are not read). `linked` is
 * this project's name at the level (its tasks' `project:`), null at project level or without a link.
 */
export const loadLevel = async (io: NfIo, ref: LevelRef, today: string, linked: string | null, clones: readonly HiveClone[] = []): Promise<NfTaskLevel> => {
  const dir = join(ref.dir, 'tasks')
  const columns = columnsFromConfig(await io.read(join(dir, 'config.json')))
  const openIds = new Set(columns.filter(column => !isClosed(column)).map(column => column.id))
  let unreachable = 0
  let dangling = 0
  const cards: Record<string, NfCard[]> = Object.fromEntries(columns.map(column => [column.id, [] as NfCard[]]))
  const add = (id: string, card: NfCard): void => {
    (cards[id] ??= []).push(card)
  }
  const counted = (slug: string): NfCard => ({ slug, title: slug, owner: null, due: null, overdue: false, project: null, isMine: false })
  const read = (text: string, slug: string): NfCard => {
    const card = parseTask(text, slug, today, false)
    // A project's own board (this repository's, or another repository's of its card) holds only its tasks.
    return { ...card, isMine: ref.kind === 'project' || ref.kind === 'remote' || (linked !== null && card.project === linked) }
  }
  for (const column of columns) {
    for (const entry of await io.list(join(dir, column.id))) {
      if (entry.isDir || !entry.name.endsWith('.md')) continue
      const slug = entry.name.replace(/\.md$/, '')
      if (isClosed(column)) {
        add(column.id, counted(slug))
        continue
      }
      const text = await io.read(join(dir, column.id, entry.name))
      if (text === null) continue
      const pointer = ref.kind === 'flowie' ? parseRef(text) : null
      if (pointer === null) {
        add(column.id, read(text, slug))
        continue
      }
      // A pointer: the hive task's fields and column, the hive always wins. One in a stale folder is drawn where its
      // hive task is (tasks.py realign moves the file); one whose hive task is closed counts as done.
      const found = await resolvePointer(io, clones, pointer)
      if (found.state === 'unresolved') unreachable += 1
      else if (found.state === 'dangling') dangling += 1
      else if (found.state === 'closed') add('done', counted(slug))
      else {
        const card = read(found.text, slug)
        add(openIds.has(found.column) ? found.column : column.id, { ...card, team: { hive: pointer.hive, folder: found.clone.name, slug: pointer.slug } })
      }
    }
  }
  // Legacy files flat in tasks/ stay readable (commands/tasks.md → Legacy files): a .md with frontmatter.
  for (const entry of await io.list(dir)) {
    if (entry.isDir || !entry.name.endsWith('.md')) continue
    const text = await io.read(join(dir, entry.name))
    const block = text === null ? null : splitFrontmatter(text).block
    if (text === null || block === null) continue
    const column = legacyColumn(asString(parseYamlSubset(block).status), columns)
    const slug = entry.name.replace(/\.md$/, '')
    if (column === null) cards.done = [...(cards.done ?? []), counted(slug)]
    else add(column.id, isClosed(column) ? counted(slug) : read(text, slug))
  }
  const open = columns.filter(column => !isClosed(column)).flatMap(column => cards[column.id] ?? [])
  return {
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    project: ref.kind === 'project' ? null : linked,
    open: open.length,
    mine: open.filter(card => card.isMine).length,
    board: buildBoard(columns, cards),
    top: [...open].sort(byPriority).slice(0, 5),
    ...(unreachable > 0 ? { unreachable } : {}),
    ...(dangling > 0 ? { dangling } : {}),
  }
}

// ── this project ──────────────────────────────────────────────────────────────────────────────

/**
 * The spelling two names of one repository share: a URL without its scheme or user (`git@host:org/repo` as
 * `host/org/repo`), lower case; a path with `~` expanded and forward slashes, lower case on Windows; no
 * trailing `.git` or slash. Equal keys, same repository — nothing fuzzier.
 */
export const locationKey = (value: string, home: string | null): string => {
  let text = value.trim()
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(text)
  if (scheme !== null) text = text.slice(scheme[0].length).replace(/^[^@/]*@/, '')
  else if (/^[\w.-]+@[\w.-]+:(?![\\/])/.test(text)) text = text.replace(/^[\w.-]+@/, '').replace(':', '/')
  else {
    if (home && /^~(?=[\\/]|$)/.test(text)) text = `${toSlash(home)}${text.slice(1)}`
    const path = toSlash(text).replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '')
    return isWindowsPath(text) ? path.toLowerCase() : path
  }
  return toSlash(text).replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase()
}

/** The `url` of `[remote "origin"]` in a git config file, or null. */
export const originUrl = (gitConfig: string): string | null => {
  let inOrigin = false
  for (const raw of gitConfig.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('[')) {
      inOrigin = /^\[remote\s+"origin"\]$/i.test(line)
      continue
    }
    const url = inOrigin ? /^url\s*=\s*(.+)$/i.exec(line) : null
    if (url !== null) return (url[1] ?? '').trim()
  }
  return null
}

/** The git config of the repository whose top folder is `dir` (a worktree's `.git` file followed to its common folder), or null. */
const gitConfigAt = async (io: NfIo, dir: string): Promise<string | null> => {
  const dotGit = (await io.read(join(dir, '.git')))?.trim() ?? ''
  if (/^gitdir:/i.test(dotGit)) {
    const gitdir = resolveFrom(dir, dotGit.replace(/^gitdir:\s*/i, ''))
    const common = (await io.read(join(gitdir, 'commondir')))?.trim()
    return (common ? await io.read(join(resolveFrom(gitdir, common), 'config')) : null) ?? (await io.read(join(gitdir, 'config')))
  }
  return io.read(join(dir, '.git/config'))
}

/** The git config of the repository holding `root`, found by walking up to the first folder with one, or null. */
const gitConfigOf = async (io: NfIo, root: string): Promise<string | null> => {
  let dir = toSlash(root)
  for (let depth = 0; depth < 32; depth += 1) {
    const config = await gitConfigAt(io, dir)
    if (config !== null) return config
    const parent = dirname(dir)
    if (parent === dir || parent === '.') return null
    dir = parent
  }
  return null
}

const parsed = (text: string | null): unknown => {
  try {
    return text === null ? null : JSON.parse(text)
  } catch {
    return null
  }
}

/** `{ projects: [...] }` or a bare list, as both registries are written. */
const entriesOf = (value: unknown): Record<string, unknown>[] => {
  const list = Array.isArray(value) ? value : value !== null && typeof value === 'object' ? (value as { projects?: unknown }).projects : null
  return Array.isArray(list) ? list.filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object') : []
}

/** This folder as the registries can list it: its path and its origin remote URL, as location keys. */
export const projectKeys = async (io: NfIo, root: string, home: string): Promise<Set<string>> => {
  const config = await gitConfigOf(io, root)
  const remote = config === null ? null : originUrl(config)
  return new Set([locationKey(root, home), ...(remote === null ? [] : [locationKey(remote, home)])])
}

/** The id (else the name) of the projects/projects.json entry whose `repos` (strings or `{ url }`) hold one of `keys`. */
export const registryProject = (registryJson: string | null, keys: ReadonlySet<string>, home: string): string | null => {
  for (const project of entriesOf(parsed(registryJson))) {
    const name = typeof project.id === 'string' && project.id.trim() !== '' ? project.id.trim() : typeof project.name === 'string' ? project.name.trim() : ''
    if (name === '') continue
    for (const repo of Array.isArray(project.repos) ? project.repos : typeof project.repos === 'string' ? [project.repos] : []) {
      const value = typeof repo === 'string' ? repo : repo !== null && typeof repo === 'object' && typeof (repo as { url?: unknown }).url === 'string' ? (repo as { url: string }).url : ''
      if (value.trim() !== '' && keys.has(locationKey(value, home))) return name
    }
  }
  return null
}

/**
 * This project at flowie level (commands/tasks.md → Levels): the flowie project this folder is linked to — the
 * `name` of its entry in ~/.neuroflow/local-projects.json, else the flowie's projects/projects.json entry that lists
 * this folder or its origin remote URL. Null when neither matches — no name guessing.
 */
export const linkedProject = async (io: NfIo, root: string, home: string, keys?: ReadonlySet<string>): Promise<string | null> => {
  const here = locationKey(root, home)
  for (const entry of entriesOf(parsed(await io.read(join(toSlash(home), '.neuroflow/local-projects.json'))))) {
    if (typeof entry.path === 'string' && typeof entry.name === 'string' && entry.name.trim() !== '' && locationKey(entry.path, home) === here) return entry.name.trim()
  }
  const registry = await io.read(join(toSlash(home), '.neuroflow/flowie/projects/projects.json'))
  return registry === null ? null : registryProject(registry, keys ?? (await projectKeys(io, root, home)), home)
}

/**
 * This project at a hive's level: the lab project of that hive's own projects/projects.json that lists this folder
 * or its origin remote URL — a hive task's `project:` names the lab project (phase-hive → --tasks). Null without one.
 */
export const hiveProject = async (io: NfIo, hiveDir: string, keys: ReadonlySet<string>, home: string): Promise<string | null> =>
  registryProject(await io.read(join(hiveDir, 'projects/projects.json')), keys, home)

const SAFE_PART = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9_-])?$/

/**
 * A repository URL as projects.py names its cache folder (`parse_repo` there, the same rules): `host/owner/repo` in
 * lower case for an https, http, ssh or scp-style git URL or a bare host/owner/repo; null for anything else — a local
 * folder, a file:// URL, an option, or a path that is not exactly host, owner and repository of safe characters.
 */
export const repoKey = (url: string): string | null => {
  const text = url.trim()
  if (text === '' || text.startsWith('-') || /\s/.test(text)) return null
  const scheme = /^(https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text)
  const scp = scheme ? null : /^[^@/:]+@([^:/]+):(.+)$/.exec(text)
  const bare = scheme || scp ? null : /^([^/:]+\.[^/:]+)\/(.+)$/.exec(text)
  const found = scheme ? [scheme[2] ?? '', scheme[3] ?? ''] : scp ? [scp[1] ?? '', scp[2] ?? ''] : bare ? [bare[1] ?? '', bare[2] ?? ''] : null
  if (found === null) return null
  const [host = '', rest = ''] = found
  const path = rest.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
  const parts = [host, ...path.split('/')].map(part => part.toLowerCase())
  if (parts.length !== 3 || !(parts[0] ?? '').includes('.') || parts.some(part => part === '.' || part === '..' || !SAFE_PART.test(part))) return null
  return parts.join('/')
}

/** The repository URLs a registry entry lists (`repos`: strings or `{ url }`). */
const reposOf = (entry: Record<string, unknown>): string[] =>
  (Array.isArray(entry.repos) ? entry.repos : typeof entry.repos === 'string' ? [entry.repos] : [])
    .map(repo => (typeof repo === 'string' ? repo : repo !== null && typeof repo === 'object' && typeof (repo as { url?: unknown }).url === 'string' ? (repo as { url: string }).url : ''))
    .filter(url => url.trim() !== '')

/**
 * The card of project `id` (neuroflow-core → Project registry): the entry without `ref` in a hive's registry, else
 * in the flowie's — a flowie pointer (`ref: hive:…`) is no card. Null when none is cloned here.
 */
export const projectCard = async (io: NfIo, home: string, hiveDirs: readonly string[], id: string): Promise<Record<string, unknown> | null> => {
  const isCard = (entry: Record<string, unknown>) => (entry.id ?? entry.name) === id && typeof entry.ref !== 'string'
  for (const dir of hiveDirs) {
    const card = entriesOf(parsed(await io.read(join(dir, 'projects/projects.json')))).find(isCard)
    if (card !== undefined) return card
  }
  return entriesOf(parsed(await io.read(join(toSlash(home), '.neuroflow/flowie/projects/projects.json')))).find(isCard) ?? null
}

/**
 * Every level's board for the views, read from the local files (never pulled): the project's, the flowie's, each
 * hive clone's, and the boards of this project's other repositories from the cache projects.py keeps in
 * ~/.neuroflow/boards/ (read-only here). This project is one card id across levels (neuroflow-core → Project
 * registry); a level whose own registry lists this repo under another name (written before that rule) keeps it.
 */
export const loadTaskView = async (io: NfIo, root: string, home: string | null, today: string): Promise<NfTaskView> => {
  const refs = await taskLevels(io, root, home)
  const keys = home === null ? null : await projectKeys(io, root, home)
  const named = new Map<string, string | null>()
  if (home !== null && keys !== null) {
    for (const ref of refs) {
      if (ref.kind === 'flowie') named.set(ref.id, await linkedProject(io, root, home, keys))
      if (ref.kind === 'hive') named.set(ref.id, await hiveProject(io, ref.dir, keys, home))
    }
  }
  const hiveDirs = refs.filter(ref => ref.kind === 'hive').map(ref => ref.dir)
  // The card id: the flowie's link, else the first hive that lists this repo (board order).
  const card = named.get('flowie') ?? refs.map(ref => named.get(ref.id) ?? null).find(id => id !== null) ?? null
  const levels: NfTaskLevel[] = []
  // Changes queued on the claude.ai workbench (pending.json, as of when workbench.py wrote it) mark their cards.
  const pending = await loadPending(io, home === null ? null : toSlash(home))
  // The hive clones a flowie pointer may lead to, read once: every folder under ~/.neuroflow/hives/, by its origin.
  const clones = home !== null && refs.some(ref => ref.kind === 'flowie') ? await hiveClones(io, home) : []
  for (const ref of refs) {
    const level = await loadLevel(io, ref, today, ref.kind === 'project' ? null : named.get(ref.id) ?? card, ref.kind === 'flowie' ? clones : [])
    const waiting = pendingSlugs(pending, ref, root)
    const mark = (item: NfCard): NfCard => (waiting.has(item.slug) ? { ...item, web: true } : item)
    levels.push(waiting.size === 0 ? level : {
      ...level,
      board: { ...level.board, columns: level.board.columns.map(column => ({ ...column, cards: column.cards.map(mark) })) },
      top: level.top.map(mark),
    })
  }
  let hasRemote = false
  if (home !== null && card !== null) {
    const entry = await projectCard(io, home, hiveDirs, card)
    const here = new Set([...(keys ?? [])].map(key => key.toLowerCase()))
    for (const url of entry === null ? [] : reposOf(entry)) {
      const key = repoKey(url)
      if (key === null || here.has(key)) continue
      hasRemote = true
      const dir = join(toSlash(home), '.neuroflow/boards', key)
      if (!(await io.exists(join(dir, '.neuroflow/tasks')))) continue
      const ref: LevelRef = { id: `remote:${key}`, kind: 'remote', name: key.split('/').slice(1).join('/'), dir: join(dir, '.neuroflow') }
      const level = await loadLevel(io, ref, today, card)
      const stamp = (await io.read(join(dir, '.neuroflow-fetched')))?.trim() ?? null
      levels.push({ ...level, fetched: stamp === '' ? null : stamp })
    }
  }
  return { levels, card, hasRemote, web: pending === null ? null : { checkedAt: pending.checkedAt, oldest: pending.oldest, count: pending.count } }
}

// ── what the views say ────────────────────────────────────────────────────────────────────────

/** `project 0 · flowie 28 (5 Oddball) · example-lab-hive 8`: open tasks per level, this project's share in brackets. */
export const levelSummary = (view: NfTaskView): string =>
  view.levels
    .map(level => `${level.name} ${level.open}${(level.kind === 'flowie' || level.kind === 'hive') && level.project !== null && level.mine > 0 ? ` (${level.mine} ${level.project})` : ''}`)
    .join(' · ')

/** The first open cards across levels: this project's first, overdue first, then by due date; level order breaks ties. */
export const topCards = (view: NfTaskView, max = 5): { level: NfTaskLevel; card: NfCard }[] =>
  view.levels
    .flatMap(level => level.top.map(card => ({ level, card })))
    .sort((a, b) => byPriority(a.card, b.card))
    .slice(0, max)

/**
 * The level the board pane opens on: the project's when it has open tasks, else the first level with open tasks
 * of this project, else the first with any open tasks, else the project's.
 */
export const openingLevel = (view: NfTaskView): string =>
  (view.levels.find(level => level.kind === 'project' && level.open > 0) ??
    view.levels.find(level => level.kind !== 'project' && level.mine > 0) ??
    view.levels.find(level => level.open > 0) ??
    view.levels[0])?.id ?? 'project'

/** The /tasks options that select a level, as commands/tasks.md spells them (nothing for the project level). */
export const levelArgs = (level: Pick<NfTaskLevel, 'kind' | 'name'>): string =>
  level.kind === 'project' ? '' : level.kind === 'flowie' ? ' --level flowie' : ` --level hive --hive ${level.name}`

/** The board's open columns in board order, drawn or not (an empty `review` is a place to move to all the same). */
export const openColumnsOf = (board: NfBoard): string[] => ((board.openColumns ?? []).length > 0 ? board.openColumns : board.columns.map(column => column.id))

/** Where a card can move: every other open column of the board, then done. */
export const moveTargets = (board: NfBoard, from: string | null): string[] => [...openColumnsOf(board).filter(id => id !== from && id !== 'done'), 'done']

/** The command a move on the board puts in the prompt: /tasks moves the file and records it. */
export const moveCommand = (level: Pick<NfTaskLevel, 'kind' | 'name'>, slug: string, column: string): string =>
  `/neuroflow:tasks${levelArgs(level)} --move ${slug} ${column}`

/**
 * The command a "take" on a hive card puts in the prompt (commands/tasks.md → Pointer tasks): the hive task on the
 * person's flowie board as a pointer, by tasks.py take; the person sends it.
 */
export const takeCommand = (hive: string, slug: string): string => `/neuroflow:tasks --level flowie --take ${slug} --hive ${hive}`

/** The hive tasks already on the flowie board as pointers, as `{hive folder}/{slug}` in lower case. */
export const takenKeys = (view: NfTaskView): Set<string> =>
  new Set(
    view.levels
      .filter(level => level.kind === 'flowie')
      .flatMap(level => level.board.columns.flatMap(column => column.cards))
      .flatMap(card => (card.team?.folder ? [`${card.team.folder.toLowerCase()}/${card.team.slug}`] : [])),
  )
