// Claude on any object: every object the app draws (a card, an inbox item, an agenda stop, a wiki page, a
// figure, a glia run, a decision, a roster row, a notification, a finding) carries `data-ask`, the JSON
// `{kind, id, level?, project?, title}`. The `a` key on a focused object and the hover "Claude" button read
// it; the ask sends it as `context.object`, and "Give a task" as the task's note. The checks are the
// server's (app_area_ai.py → ask_object): a known kind, bounded one-line strings, never a file path.

export const ASK_KINDS = ['task', 'stop', 'page', 'figure', 'run', 'decision', 'person', 'item', 'finding'] as const
export type AskKind = (typeof ASK_KINDS)[number]

export interface AskObject {
  kind: AskKind
  id: string
  title: string
  level?: string
  project?: string
}

/** What each kind is called on the chip and in a task's note. */
export const KIND_WORD: Record<AskKind, string> = {
  task: 'task', stop: 'agenda item', page: 'wiki page', figure: 'figure', run: 'run', decision: 'decision',
  person: 'person', item: 'item', finding: 'finding',
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@+#=/ -]{0,199}$/
const LEVEL_RE = /^(project|flowie|hive:[A-Za-z0-9][A-Za-z0-9._-]{0,99}|repo:[A-Za-z0-9][A-Za-z0-9._/-]{0,199})$/
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const ABS_PATH_RE = /(^|[\s"'(=,;])(~[/\\]|\/[^/\s]+\/|[A-Za-z]:[/\\])|\\\\/
export const TITLE_MAX = 300

/** Why a value is not an object a question may be about (null: it is one). The server checks the same. */
export function askObjectProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'context.object must be {kind, id, title, level?, project?}'
  const o = value as Record<string, unknown>
  if (!ASK_KINDS.includes(o['kind'] as AskKind)) return `context.object.kind is one of ${ASK_KINDS.join(', ')}`
  const id = o['id']
  if (typeof id !== 'string' || !ID_RE.test(id) || /^[A-Za-z]:/.test(id) || id.split(/[/:]/).includes('..')) {
    return 'context.object.id must be an id of 1-200 characters, never a file path'
  }
  const title = o['title']
  if (typeof title !== 'string' || !title.trim() || title.length > TITLE_MAX || CONTROL_RE.test(title) || ABS_PATH_RE.test(title)) {
    return `context.object.title must be one line of 1-${TITLE_MAX} characters, no file path`
  }
  const level = o['level']
  if (level !== undefined && (typeof level !== 'string' || !LEVEL_RE.test(level) || level.split('/').includes('..'))) {
    return 'context.object.level must be project, flowie, hive:{name} or repo:{host/owner/repo}'
  }
  const project = o['project']
  if (project !== undefined && (typeof project !== 'string' || !PROJECT_RE.test(project) || !project.replace(/\./g, ''))) {
    return "context.object.project must be a project's card id, never a path"
  }
  return null
}

/** The object as the server keeps it: the known keys only, the title trimmed. */
export function cleanObject(o: AskObject): AskObject {
  const out: AskObject = { kind: o.kind, id: o.id, title: o.title.trim() }
  if (o.level) out.level = o.level
  if (o.project) out.project = o.project
  return out
}

const PATH_IN_TEXT = /(^|[\s"'(=,;])(?:~[/\\]|\/[^/\s]+\/|[A-Za-z]:[/\\])\S*|\\\\\S*/g

/** The `data-ask` attribute of an object: one line, a file path in the title shown as "…", the title cut to fit;
 *  `undefined` when the object still would not pass (an id that is a path). */
export function askAttr(o: { kind: AskKind; id: string; title: string; level?: string | null; project?: string | null }): string | undefined {
  const title = o.title.replace(/\s+/g, ' ').replace(PATH_IN_TEXT, '$1…').trim().slice(0, TITLE_MAX)
  const obj: AskObject = { kind: o.kind, id: o.id, title }
  if (o.level) obj.level = o.level
  if (o.project) obj.project = o.project
  return askObjectProblem(obj) ? undefined : JSON.stringify(obj)
}

/** The object an element stands for: its own or its nearest ancestor's `data-ask`; null for none or a bad one. */
export function readAsk(el: Element | null): { el: Element; obj: AskObject } | null {
  // an SVG dot (the wiki graph) carries it as well as an HTML row
  const host = el && typeof el.closest === 'function' ? el.closest('[data-ask]') : null
  const raw = host?.getAttribute('data-ask')
  if (!host || !raw) return null
  try {
    const obj = JSON.parse(raw) as unknown
    return askObjectProblem(obj) ? null : { el: host, obj: cleanObject(obj as AskObject) }
  } catch {
    return null
  }
}

/** "figure · Grand-average ERP", the chip's words. */
export function chipText(o: AskObject): string {
  return `${KIND_WORD[o.kind]} · ${o.title}`
}

/** The object as a task's note: what it is, where it lives, its id. */
export function objectText(o: AskObject): string {
  const where = [o.level && `level ${o.level}`, o.project && `project ${o.project}`].filter(Boolean).join(', ')
  return `About the ${KIND_WORD[o.kind]} “${o.title}” (${o.kind} ${o.id}${where ? `, ${where}` : ''}), asked from the neuroflow app.`
}

/** A task on the flowie or a hive board: Claude changes it there (a board run, POST /api/ai/give), never as a new
 *  project task. The server checks the same (app_area_ai.py → board_object). */
export function boardObject(o: AskObject | undefined): boolean {
  return !!o && o.kind === 'task' && /^(flowie|hive:[A-Za-z0-9][A-Za-z0-9._-]{0,99})$/.test(o.level ?? '') && /^[a-z0-9][a-z0-9-]{0,80}$/.test(o.id)
}

/** A task object of the project board goes to Claude as itself (its slug); anything else becomes a new task. */
export function givesSlug(o: AskObject): boolean {
  return o.kind === 'task' && (!o.level || o.level === 'project')
}
