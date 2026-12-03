// Team: how the team's projects are doing and what happened, for the team as a whole — never anyone's share of
// it. Celebrations of milestones just reached, the lab pulse, the weekly review, health updates and named
// milestones (hive app/health/{project}.jsonl), the git-log feed of the hives and your projects, saved views,
// and the invite text. Health updates, milestones and team views wait for your push like every hive change.

import { useEffect, useState } from 'preact/hooks'
import { describeError, postJson } from '../../api/client'
import { Glyph } from '../../design/Glyph'
import { todayIso } from '../../lib/dates'
import { href, route } from '../../router'
import { invalidate } from '../../store/query'
import { Link } from '../../shell/Link'
import { api } from '../../store/data'
import { asksForPush, requestPush } from '../../store/tasks'
import { toast } from '../../store/toasts'
import { LevelLabel, Loading, PageHead, Section } from '../parts'
import { hiveLevels, pickHive, teamApi } from './api'
import { CelebrationRing, PulseRing } from './rings'
import { PULSE_WORD, STATUS, toCelebrate } from './team-model'
import { relativeDay, shortDate, when } from './time'
import type { FeedEntry, HealthStatus, Milestone, ProjectHealth, Pulse, Review, SavedView, TeamHealth } from './types'
import { HiveScope } from '../HiveScope'
import './team.css'

const SEEN_KEY = 'nf-app-celebrated'

function readSeen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

function writeSeen(ids: Set<string>): void {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...ids].slice(-200)))
  } catch {
    // a private window: the celebration shows again next time, which is no great loss
  }
}

function afterWrite(level: string, result: { sync?: string; needs_push?: boolean }, what: string): void {
  if (asksForPush(result)) {
    toast(`${what}: it waits on this machine until you push`, { action: { label: 'Push', run: () => requestPush(level) } })
  } else toast(what)
}

// ── celebrations ────────────────────────────────────────────────────────────────────────────────

function Celebrations({ health }: { health: TeamHealth }) {
  const [seen, setSeen] = useState(readSeen)
  const items = toCelebrate(health.projects, seen, new Date())
  if (!items.length) return null
  const done = (id: string) => {
    const next = new Set(seen).add(id)
    writeSeen(next)
    setSeen(next)
  }
  return (
    <section class="ap-celebrations" aria-label="Celebrations">
      {items.slice(0, 3).map(c => (
        <div key={c.id} class="ap-celebration" role="status">
          <CelebrationRing />
          <div>
            <p class="ap-label">{c.type === 'paper' ? 'Paper submitted' : 'Milestone reached'}</p>
            <p class="ap-celebration__name">{c.name}</p>
            <p class="ap-quiet">{c.project}{c.by ? ` · marked by ${c.by}` : ''} · {when(c.at)}</p>
          </div>
          <button type="button" class="ap-btn is-quiet is-small" onClick={() => done(c.id)}>Celebrated</button>
        </div>
      ))}
    </section>
  )
}

// ── the pulse and the weekly review ─────────────────────────────────────────────────────────────

function PulsePanel({ pulse }: { pulse: Pulse }) {
  const today = pulse.days.at(-1)
  const busiest = Math.max(...pulse.days.map(d => d.level))
  return (
    <div class="ap-pulsepanel">
      <PulseRing pulse={pulse} />
      <div class="ap-pulsepanel__text">
        <p><span class="ap-pulsepanel__big">{pulse.total}</span> changes in {pulse.days.length} days</p>
        <p class="ap-quiet">Today: {PULSE_WORD[today?.level ?? 0]}. One dot a day, clockwise from {shortDate(pulse.from)}; a bigger dot, a busier day{busiest === 0 ? ' (all quiet so far)' : ''}.</p>
        <p class="ap-quiet">The whole team together, from git: never one person’s share, never a ranking.</p>
      </div>
    </div>
  )
}

function ReviewPanel({ review }: { review: Review }) {
  const today = todayIso()
  return (
    <div class="ap-review">
      <p class="ap-quiet">{shortDate(review.from)} to {shortDate(review.to)} · {review.activity.commits} changes on {review.activity.active_days} {review.activity.active_days === 1 ? 'day' : 'days'}</p>
      <div class="ap-review__cols">
        <div>
          <h3 class="ap-label">Finished · {review.done.length + review.milestones.length}</h3>
          <ul class="ap-list">
            {review.milestones.map(m => <li key={m.id}><Glyph name="current" /> <span><b>{m.name}</b> <span class="ap-quiet">{m.type === 'paper' ? 'paper submitted' : 'milestone'} · {m.project}</span></span></li>)}
            {review.done.map(d => <li key={`${d.level}:${d.slug}`}><Glyph name="visited" /> <span>{d.title} <span class="ap-quiet">done · {d.source}</span></span></li>)}
            {!review.done.length && !review.milestones.length && <li class="ap-quiet">Nothing marked done this week.</li>}
          </ul>
          {review.meetings.length > 0 && (
            <>
              <h3 class="ap-label">Met</h3>
              <ul class="ap-list">{review.meetings.map(m => <li key={`${m.level}:${m.date}:${m.title}`}><Glyph name="none" /> <span>{m.title} <span class="ap-quiet">{shortDate(m.date)} · {m.source}</span></span></li>)}</ul>
            </>
          )}
        </div>
        <div>
          <h3 class="ap-label">Next seven days</h3>
          <ul class="ap-list">
            {review.next.map(n => (
              <li key={`${n.kind}:${n.what}:${n.date}`}><Glyph name={n.date.slice(0, 10) <= today ? 'warn' : 'soon'} /> <span>{n.what} <span class="ap-quiet">{n.kind} · {relativeDay(n.date.slice(0, 10), today)}</span></span></li>
            ))}
            {review.due.map(d => (
              <li key={`${d.level}:${d.slug}`}><Glyph name="soon" /> <span>{d.title} <span class="ap-quiet">task due · {relativeDay(d.due, today)}</span></span></li>
            ))}
            {!review.next.length && !review.due.length && <li class="ap-quiet">Nothing dated in the next seven days.</li>}
          </ul>
          {review.health.length > 0 && (
            <>
              <h3 class="ap-label">Health this week</h3>
              <ul class="ap-list">
                {review.health.slice(0, 5).map(u => <li key={`${u.project}:${u.at}`}><Glyph name={STATUS[u.status].glyph} /> <span>{u.project}: {STATUS[u.status].word} <span class="ap-quiet">{when(u.at)}</span></span></li>)}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ── health and milestones ───────────────────────────────────────────────────────────────────────

function MilestoneRow({ m, level, project, screen }: { m: Milestone; level: string; project: string; screen: boolean }) {
  const reach = () => {
    postJson<{ celebrate: boolean; sync?: string; needs_push?: boolean }>('/api/team/milestone', { level, project, id: m.id, name: m.name, due: m.due, type: m.type, state: 'reached' })
      .then(result => {
        teamApi.health(level).invalidate()
        invalidate('/api/team/review')
        afterWrite(level, result, `Reached: ${m.name}`)
      }, error => toast(`Could not save: ${describeError(error)}`, { kind: 'error' }))
  }
  return (
    <li class={`ap-milestone is-${m.state}`}>
      <Glyph name={m.state === 'reached' ? 'visited' : 'not-started'} />
      <span class="ap-milestone__name">{m.name}</span>
      <span class="ap-quiet">{m.state === 'reached' ? `reached ${m.reached_at ? when(m.reached_at) : ''}` : m.due ? `planned · ${relativeDay(m.due)}` : 'planned'}{m.type === 'paper' ? ' · paper' : ''}</span>
      {m.state === 'planned' && !screen && <button type="button" class="ap-btn is-quiet is-small" onClick={reach}>Mark reached</button>}
    </li>
  )
}

function ProjectCard({ p, level, screen }: { p: ProjectHealth; level: string; screen: boolean }) {
  const s = p.latest ? STATUS[p.latest.status] : null
  return (
    <article class="ap-hcard" aria-labelledby={`hc-${p.project}`}>
      <header class="ap-hcard__head">
        <h3 id={`hc-${p.project}`} class="ap-hcard__name">{p.project}</h3>
        {s ? <span class={`ap-status is-${p.latest!.status}`}><Glyph name={s.glyph} /> {s.word}</span> : <span class="ap-status is-none"><Glyph name="none" /> no update yet</span>}
      </header>
      {p.latest && (
        <>
          <p class="ap-hcard__text">{p.latest.text}</p>
          <p class="ap-quiet">{p.latest.by ?? 'someone'} · {when(p.latest.at)}</p>
        </>
      )}
      {p.milestones.length > 0 && (
        <ul class="ap-milestones" aria-label={`Milestones of ${p.project}`}>
          {p.milestones.map(m => <MilestoneRow key={m.id} m={m} level={level} project={p.project} screen={screen} />)}
        </ul>
      )}
    </article>
  )
}

function HealthForms({ level, projects }: { level: string; projects: string[] }) {
  const [project, setProject] = useState(projects[0] ?? '')
  const [status, setStatus] = useState<HealthStatus>('on-track')
  const [text, setText] = useState('')
  const [name, setName] = useState('')
  const [due, setDue] = useState('')
  const [type, setType] = useState<'milestone' | 'paper'>('milestone')
  const refresh = () => {
    teamApi.health(level).invalidate()
    invalidate('/api/team/review')
  }
  const postUpdate = (e: Event) => {
    e.preventDefault()
    if (!project || !text.trim()) return
    postJson<{ sync?: string; needs_push?: boolean }>('/api/team/health', { level, project, status, text })
      .then(result => {
        setText('')
        refresh()
        afterWrite(level, result, `Health update for ${project}`)
      }, error => toast(`Could not save: ${describeError(error)}`, { kind: 'error' }))
  }
  const postMilestone = (e: Event) => {
    e.preventDefault()
    if (!project || !name.trim()) return
    postJson<{ sync?: string; needs_push?: boolean }>('/api/team/milestone', { level, project, name, type, state: 'planned', ...(due ? { due } : {}) })
      .then(result => {
        setName('')
        setDue('')
        refresh()
        afterWrite(level, result, `Milestone for ${project}`)
      }, error => toast(`Could not save: ${describeError(error)}`, { kind: 'error' }))
  }
  const projectField = (id: string) => (
    <label class="ap-field"><span class="ap-label">Project</span>
      <input id={id} type="text" list="ap-team-projects" value={project} onInput={e => setProject((e.currentTarget as HTMLInputElement).value.trim())} />
    </label>
  )
  return (
    <div class="ap-hforms">
      <datalist id="ap-team-projects">{projects.map(p => <option key={p} value={p} />)}</datalist>
      <form class="ap-hform" onSubmit={postUpdate} aria-label="Post a health update">
        <h3 class="ap-label">Post a health update</h3>
        <div class="ap-hform__row">
          {projectField('ap-hu-project')}
          <label class="ap-field"><span class="ap-label">Status</span>
            <select value={status} onChange={e => setStatus((e.currentTarget as HTMLSelectElement).value as HealthStatus)}>
              {(Object.keys(STATUS) as HealthStatus[]).map(k => <option key={k} value={k}>{STATUS[k].word}</option>)}
            </select>
          </label>
        </div>
        <label class="ap-field"><span class="ap-label">What changed</span>
          <textarea rows={2} value={text} maxLength={2000} onInput={e => setText((e.currentTarget as HTMLTextAreaElement).value)} placeholder="Preprocessing done for 24 of 24; ICA labelling half done." />
        </label>
        <button type="submit" class="ap-btn" disabled={!project || !text.trim()}>Post the update</button>
      </form>
      <form class="ap-hform" onSubmit={postMilestone} aria-label="Name a milestone">
        <h3 class="ap-label">Name a milestone</h3>
        <div class="ap-hform__row">
          {projectField('ap-ms-project')}
          <label class="ap-field"><span class="ap-label">Kind</span>
            <select value={type} onChange={e => setType((e.currentTarget as HTMLSelectElement).value as 'milestone' | 'paper')}>
              <option value="milestone">Milestone</option>
              <option value="paper">Paper submitted</option>
            </select>
          </label>
        </div>
        <div class="ap-hform__row">
          <label class="ap-field is-wide"><span class="ap-label">Name</span>
            <input type="text" value={name} maxLength={200} onInput={e => setName((e.currentTarget as HTMLInputElement).value)} placeholder="Data collection complete" />
          </label>
          <label class="ap-field"><span class="ap-label">Planned for</span>
            <input type="date" value={due} onInput={e => setDue((e.currentTarget as HTMLInputElement).value)} />
          </label>
        </div>
        <button type="submit" class="ap-btn is-quiet" disabled={!project || !name.trim()}>Add the milestone</button>
      </form>
    </div>
  )
}

// ── the feed, saved views, the invite ───────────────────────────────────────────────────────────

const FEED_WORD: Record<FeedEntry['kind'], string> = { task: 'task', health: 'health', milestone: 'milestone', commit: 'commit' }
const FEED_GLYPH = { task: 'card', health: 'visited', milestone: 'current', commit: 'none' } as const

function FeedList({ entries }: { entries: FeedEntry[] }) {
  if (!entries.length) return <p class="ap-empty">Nothing in the last two weeks.</p>
  return (
    <ol class="ap-feed">
      {entries.slice(0, 40).map(e => (
        <li key={`${e.source.name}:${e.sha}`} class="ap-feed__item">
          <Glyph name={FEED_GLYPH[e.kind]} />
          <span class="ap-feed__subject">{e.subject}</span>
          <span class="ap-feed__meta"><span class="ap-feed__kind">{FEED_WORD[e.kind]}</span> · {e.source.name} · {e.author} · <time dateTime={e.at}>{when(e.at)}</time></span>
        </li>
      ))}
    </ol>
  )
}

/** The flowie's saved views and the selected hive's (`hive`), each labelled with where it is saved. */
function Views({ views, ctxHives, hive, screen }: { views: SavedView[]; ctxHives: { level: string; name: string }[]; hive: string | null; screen: boolean }) {
  const [name, setName] = useState('')
  const [path, setPath] = useState('/board?level=flowie')
  const [level, setLevel] = useState(screen ? (hive ?? ctxHives[0]?.level ?? '') : 'flowie')
  const targets = hive ? ctxHives.filter(h => h.level === hive) : ctxHives
  const refresh = () => invalidate('/api/views')
  const save = (e: Event) => {
    e.preventDefault()
    postJson<{ sync?: string; needs_push?: boolean }>('/api/views', { level, name, path: path.trim() })
      .then(result => {
        setName('')
        refresh()
        afterWrite(level, result, `Saved the view “${name}”`)
      }, error => toast(`Could not save: ${describeError(error)}`, { kind: 'error' }))
  }
  const remove = (v: SavedView) => {
    postJson<{ sync?: string; needs_push?: boolean }>('/api/views/delete', { level: v.level, slug: v.slug })
      .then(result => {
        refresh()
        afterWrite(v.level, result, `Removed the view “${v.name}”`)
      }, error => toast(`Could not remove: ${describeError(error)}`, { kind: 'error' }))
  }
  const where = (l: string) => (l === 'flowie' ? 'yours' : `team · ${ctxHives.find(h => h.level === l)?.name ?? l}`)
  return (
    <div class="ap-views">
      {views.length ? (
        <ul class="ap-list">
          {views.map(v => (
            <li key={`${v.level}:${v.slug}`} class="ap-views__row">
              <Glyph name={v.level === 'flowie' ? 'mark' : 'team'} />
              <Link to={v.path}>{v.name}</Link>
              <span class="ap-quiet">{where(v.level)} · <span class="ap-mono">{v.path}</span></span>
              {!screen && <button type="button" class="ap-btn is-quiet is-small" aria-label={`Remove the view ${v.name}`} onClick={() => remove(v)}>Remove</button>}
            </li>
          ))}
        </ul>
      ) : <p class="ap-quiet">No saved views yet.</p>}
      {!screen && (
        <form class="ap-views__add" onSubmit={save} aria-label="Save a view">
          <label class="ap-field"><span class="ap-label">Name</span><input type="text" value={name} maxLength={80} placeholder="Lab board, overdue" onInput={e => setName((e.currentTarget as HTMLInputElement).value)} /></label>
          <label class="ap-field is-wide"><span class="ap-label">Address in the app</span><input type="text" value={path} onInput={e => setPath((e.currentTarget as HTMLInputElement).value)} /></label>
          <label class="ap-field"><span class="ap-label">For</span>
            <select value={level} onChange={e => setLevel((e.currentTarget as HTMLSelectElement).value)}>
              <option value="flowie">Me (flowie)</option>
              {targets.map(h => <option key={h.level} value={h.level}>The team: {h.name}</option>)}
            </select>
          </label>
          <button type="submit" class="ap-btn is-quiet" disabled={!name.trim() || !path.trim()}>Save the view</button>
        </form>
      )}
    </div>
  )
}

function InvitePanel({ level }: { level: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Loading q={teamApi.invite(level)} what="the invite">
      {invite => (
        <div class="ap-invite">
          <p class="ap-quiet">A text to send a colleague. It holds no link and no key: joining still takes access to <span class="ap-mono">{invite.repo}</span> from whoever runs it.</p>
          <label class="ap-field"><span class="ap-label">Invite to {invite.name}</span>
            <textarea readOnly rows={6} value={invite.text} onFocus={e => (e.currentTarget as HTMLTextAreaElement).select()} />
          </label>
          <button type="button" class="ap-btn is-quiet" onClick={() => {
            const done = () => {
              setCopied(true)
              toast('The invite is on the clipboard')
            }
            if (navigator.clipboard) navigator.clipboard.writeText(invite.text).then(done, () => toast('Copy it from the box: the browser refused the clipboard', { kind: 'error' }))
            else toast('Copy it from the box: this browser has no clipboard access', { kind: 'error' })
          }}>{copied ? 'Copied' : 'Copy the invite'}</button>
        </div>
      )}
    </Loading>
  )
}

/** False for the first frame of the view, then true: what sits below the fold renders right after the first paint,
 * so a view change stays within its 100 ms. */
function useAfterFirstPaint(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => { timer = setTimeout(() => setReady(true), 0) })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [])
  return ready
}

export function Team(_: { peek?: boolean }) {
  const later = useAfterFirstPaint()
  const ctx = api.context().data.value
  const level = pickHive(ctx, route.value.query.get('hive'))
  const hives = (ctx?.hives ?? []).map((h, i) => ({ level: hiveLevels(ctx)[i]!, name: h.name }))
  const hiveName = hives.find(h => h.level === level)?.name ?? 'this hive'
  const screen = !!ctx?.screen
  return (
    <div class="ap-view ap-team">
      <PageHead title="Team" sub="How the team’s projects are doing and what happened, for the team as a whole." />
      {hives.length > 1 ? (
        <nav class="ap-tabs" aria-label="Hives">
          {hives.map(h => <Link key={h.level} to={href('/team', { hive: h.level })} class={`ap-tab${h.level === level ? ' is-current' : ''}`} aria-current={h.level === level ? 'page' : undefined}><LevelLabel level={h.level} /></Link>)}
          <HiveScope compact />
        </nav>
      ) : <div class="ap-team__scope"><HiveScope /></div>}
      {level && teamApi.health(level).data.value && <Celebrations health={teamApi.health(level).data.value!} />}
      <div class="ap-team__top">
        <Section label="Lab pulse">
          <Loading q={teamApi.pulse(level)} what="the pulse">{pulse => <PulsePanel pulse={pulse} />}</Loading>
        </Section>
        <Section label="This week">
          <Loading q={teamApi.review(level)} what="the weekly review">{review => <ReviewPanel review={review} />}</Loading>
        </Section>
      </div>
      {level ? (
        <Section label="Project health and milestones">
          <Loading q={teamApi.health(level)} what="project health">
            {health => (
              <>
                {health.projects.length
                  ? <div class="ap-hcards">{health.projects.map(p => <ProjectCard key={p.project} p={p} level={level} screen={screen} />)}</div>
                  : <p class="ap-empty">No project in {health.name || hiveName} has a health update yet.</p>}
                {!screen && later && <HealthForms level={level} projects={health.projects.map(p => p.project)} />}
              </>
            )}
          </Loading>
        </Section>
      ) : <p class="ap-empty">No hive here: health updates and milestones are a hive’s. Join one with <span class="ap-mono">/neuroflow:hive --init</span>.</p>}
      {later && <div class="ap-team__bottom">
        <Section label="What happened">
          <Loading q={teamApi.feed(level)} what="the feed">{feed => <FeedList entries={feed.entries} />}</Loading>
        </Section>
        <div class="ap-team__side">
          <Section label="Saved views">
            <Loading q={teamApi.views(level)} what="the saved views">{v => <Views key={level ?? ''} views={v.views} ctxHives={hives} hive={level} screen={screen} />}</Loading>
          </Section>
          {level && !screen && (
            <Section label="Invite">
              <InvitePanel level={level} />
            </Section>
          )}
        </div>
      </div>}
    </div>
  )
}
