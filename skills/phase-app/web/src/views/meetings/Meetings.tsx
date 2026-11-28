// Meetings: every meeting this window may see (the project's, the flowie's, each hive's), the dates of
// every recurring series (Series.tsx: a date without a file opens its date dialog), the next one with
// its countdown, a month calendar with the agenda ring of the chosen meeting, and the people of each
// hive (presence: opt-in, no history). j/k walk the list, v switches list and calendar, [ and ]
// change the month, n starts a new series.

import { useEffect, useState } from 'preact/hooks'
import { postJson } from '../../api/client'
import { Glyph } from '../../design/Glyph'
import { dateFormat } from '../../lib/dates'
import { AgendaRing, PeopleRing } from '../../design/rings'
import { href, navigate, route } from '../../router'
import { register } from '../../shell/keys'
import { Kbd, Link } from '../../shell/Link'
import { dialogOpen } from '../../shell/ui'
import { api } from '../../store/data'
import { Loading, PageHead, Section } from '../parts'
import { meetingPath, meetingsApi } from './data'
import {
  STATE_GLYPH, STATE_WORD, agendaItems, byLevel, countdownText, iso, meetingsOn, monthGrid, rowKey, secondsUntil, shiftMonth, whenText,
} from './model'
import { ChosenDate, DateDialog, SeriesSection, dateFor, dateOfRow, newSeries, seriesDialog } from './Series'
import type { MeetingRow, MeetingsAll, Presence } from './types'
import './meetings.css'

/** Re-renders every `ms` while mounted (countdowns). */
export function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}

export function StateMark({ row, now }: { row: Pick<MeetingRow, 'state' | 'start'>; now: Date }) {
  const s = secondsUntil(row.start, now)
  const upcoming = row.state === 'next' || row.state === 'upcoming'
  return (
    <span class={`ap-mstate is-${row.state}`}>
      <Glyph name={STATE_GLYPH[row.state]} />
      <span>{STATE_WORD[row.state]}</span>
      {upcoming && s !== null && <span class="ap-mstate__in">{countdownText(s)}</span>}
    </span>
  )
}

function Row({ row, now }: { row: MeetingRow; now: Date }) {
  const date = dateOfRow(row)
  const inner = (
    <>
      <span class="ap-mrow__when ap-mono" data-meeting={row.file ?? undefined}>{whenText(row.start)}</span>
      <span class="ap-mrow__title">{row.title}</span>
      {row.cancelled && row.reason && <span class="ap-mrow__reason">{row.reason}</span>}
    </>
  )
  return (
    <li class={`ap-mrow is-${row.state}`} data-series={row.series ?? undefined} data-date={row.occurrence ?? undefined}>
      {row.file
        ? <Link to={href(meetingPath(row.level, row.file))} class="ap-mrow__link" peek>{inner}</Link>
        : <button type="button" class="ap-mrow__link" aria-haspopup="dialog" onClick={() => (dateFor.value = date)}>{inner}</button>}
      <StateMark row={row} now={now} />
      <span class="ap-mrow__level">{row.private && <span class="ap-sr">private: </span>}{row.level_name}{row.location ? ` · ${row.location}` : ''}</span>
      <span class="ap-mrow__people">
        {row.attendees.length ? `${row.attendees.length} ${row.attendees.length === 1 ? 'person' : 'people'}` : ''}{row.live && <span class="ap-chip">live</span>}
        {row.file && date && <button type="button" class="ap-btn is-quiet is-small" aria-label={`This date of ${row.title}`} onClick={() => (dateFor.value = date)}>This date…</button>}
      </span>
    </li>
  )
}

function NextBanner({ data, now }: { data: MeetingsAll; now: Date }) {
  const next = data.next
  if (!next) return <p class="ap-quiet">No meeting ahead. /neuroflow:meeting --new in Claude Code schedules one.</p>
  const row = data.meetings.find(m => rowKey(m) === rowKey(next))
  const date = row ? dateOfRow(row) : null
  const s = secondsUntil(next.start, now)
  return (
    <div class={`ap-mnext is-${next.state}`}>
      <span class="ap-label">{next.state === 'now' ? 'Now' : 'Next meeting'}</span>
      {next.file
        ? <Link to={href(meetingPath(next.level, next.file))} class="ap-mnext__title">{next.title}</Link>
        : <button type="button" class="ap-mnext__title ap-mnext__date" aria-haspopup="dialog" onClick={() => (dateFor.value = date)}>{next.title}</button>}
      <span class="ap-mnext__facts">
        <span class="ap-mono">{whenText(next.start)}</span>
        <span>{row?.level_name}</span>
        {s !== null && <span class="ap-mnext__count" role="timer" aria-live="off">{next.state === 'now' ? 'running now' : countdownText(s)}</span>}
      </span>
    </div>
  )
}

function Calendar({ rows, month, onMonth }: { rows: MeetingRow[]; month: string; onMonth: (m: string) => void }) {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const grid = monthGrid(y, m - 1)
  const today = iso(new Date())
  const firstNext = rows.find(r => r.state === 'next' || r.state === 'now')
  const [picked, setPicked] = useState<string | null>(firstNext ? rowKey(firstNext) : null)
  const chosen = rows.find(r => rowKey(r) === picked) ?? null
  const label = dateFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1))
  return (
    <div class="ap-cal">
      <div class="ap-cal__month">
        <div class="ap-cal__head">
          <button type="button" class="ap-btn is-quiet is-small" onClick={() => onMonth(shiftMonth(month, -1))}>Earlier <Kbd keys="[" /></button>
          <h2 class="ap-h2" aria-live="polite">{label}</h2>
          <button type="button" class="ap-btn is-quiet is-small" onClick={() => onMonth(shiftMonth(month, 1))}>Later <Kbd keys="]" /></button>
        </div>
        <table class="ap-cal__grid">
          <caption class="ap-sr">Meetings in {label}</caption>
          <thead><tr>{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <th key={d} scope="col">{d}</th>)}</tr></thead>
          <tbody>
            {grid.map((week, w) => (
              <tr key={w}>
                {week.map(day => {
                  const on = meetingsOn(rows, day)
                  const out = !day.startsWith(month)
                  return (
                    <td key={day} class={`${out ? 'is-out' : ''}${day === today ? ' is-today' : ''}`}>
                      <span class="ap-cal__day">{Number(day.slice(8))}{day === today && <span class="ap-sr"> (today)</span>}</span>
                      {on.map(r => (
                        <button key={rowKey(r)} type="button"
                          class={`ap-cal__meeting is-${r.state}${chosen === r ? ' is-chosen' : ''}`}
                          aria-pressed={chosen === r}
                          onClick={() => setPicked(rowKey(r))}>
                          <Glyph name={STATE_GLYPH[r.state]} />
                          <span class="ap-cal__time">{r.start?.slice(11, 16)}</span>
                          <span class="ap-cal__title">{r.title}</span>
                          <span class="ap-sr">, {STATE_WORD[r.state]}</span>
                        </button>
                      ))}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div class="ap-cal__side">
        {chosen ? chosen.file ? <ChosenMeeting row={chosen} file={chosen.file} /> : <ChosenDate row={chosen} /> : <p class="ap-quiet">Pick a meeting to see its agenda ring.</p>}
      </div>
    </div>
  )
}

function ChosenMeeting({ row, file }: { row: MeetingRow; file: string }) {
  const q = meetingsApi.detail(row.level, file)
  useEffect(() => {
    void q.load()
  }, [q.url])
  const detail = q.data.value
  const stops = detail?.stops.filter(s => !s.private) ?? []
  const items = agendaItems(stops, row.minutes, null)
  return (
    <div class="ap-cal__chosen">
      <span class="ap-label">{row.level_name} · {whenText(row.start)} · {row.minutes} min</span>
      <h3 class="ap-cal__chosen-title"><Link to={href(meetingPath(row.level, file))}>{row.title}</Link></h3>
      {items.length > 0
        ? <AgendaRing items={items} size={200} label={`Agenda of ${row.title}`} />
        : <p class="ap-quiet">{detail ? 'No agenda yet: /neuroflow:meeting --prepare fills it.' : 'Reading the agenda…'}</p>}
      {stops.length > 0 && (
        <ol class="ap-cal__stops">
          {stops.map(s => <li key={s.id}><span class="ap-label">{s.kind}</span> {s.text}</li>)}
        </ol>
      )}
    </div>
  )
}

/** What the live-sync consent means here, in one line (neuroflow-core → Live sync: two yeses). */
export function consentText(c: { person: boolean; team: boolean; live: boolean }): string {
  if (c.live) return 'Live sync is on here: presence and live-meeting events leave on their own.'
  const missing = [!c.person && 'your app_live in user.yaml', !c.team && 'the team’s live switch in app/app.json'].filter(Boolean).join(' and ')
  return `Live sync is off (${missing}): presence stays here, and live events wait for a push you confirm.`
}

const PRESENCE_WORD ={ online: 'online', away: 'away', offline: 'offline' } as const
const PRESENCE_GLYPH = { online: 'visited', away: 'not-started', offline: 'none' } as const

export function People({ data, screen }: { data: Presence; screen: boolean }) {
  const [busy, setBusy] = useState(false)
  const turnOn = async () => {
    setBusy(true)
    try {
      await postJson('/api/settings', { user: { app_presence: 'on' } })
      api.settings().invalidate()
      meetingsApi.presence().invalidate()
    } finally {
      setBusy(false)
    }
  }
  if (!data.hives.length) return <p class="ap-quiet">No hive here: presence is shared within a team (/neuroflow:hive --init).</p>
  return (
    <div class="ap-presence">
      {data.hives.map(hive => {
        const people = data.people.filter(p => p.level === hive.level)
        return (
          <div key={hive.level} class="ap-presence__hive">
            <PeopleRing people={people.map(p => ({ handle: p.handle, present: p.state === 'online' }))} size={96} label={`${hive.name}: who is online`} />
            <div>
              <h3 class="ap-presence__name">{hive.name}</h3>
              {people.length
                ? (
                  <ul class="ap-presence__list">
                    {people.map(p => (
                      <li key={p.handle} class={`is-${p.state}`}><Glyph name={PRESENCE_GLYPH[p.state]} /> @{p.handle} <span class="ap-quiet">{PRESENCE_WORD[p.state]}</span></li>
                    ))}
                  </ul>
                )
                : <p class="ap-quiet">Nobody shares their presence here yet.</p>}
              <p class="ap-quiet ap-presence__rule">{consentText(hive)}</p>
            </div>
          </div>
        )
      })}
      {!data.opt_in && !screen && (
        <p class="ap-presence__opt">
          Your presence is off: nobody sees whether you are online. Presence keeps no history and no statistics.
          <button type="button" class="ap-btn is-quiet is-small" disabled={busy} onClick={() => void turnOn()}>Share that I am online</button>
        </p>
      )}
    </div>
  )
}

export function Meetings({ peek = false }: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = meetingsApi.all()
  const pq = meetingsApi.presence()
  const params = route.value.query
  const view = params.get('view') === 'calendar' ? 'calendar' : 'list'
  const level = params.get('level') ?? 'all'
  const now = useNow(1000)
  const [month, setMonth] = useState(() => {
    const next = q.data.value?.next?.start
    return (next ?? iso(new Date())).slice(0, 7)
  })
  useEffect(() => {
    void pq.load()
  }, [])

  useEffect(() => {
    if (peek) return
    const active = () => !dialogOpen.value && !seriesDialog() && route.value.name === 'meetings'
    const rows = () => [...document.querySelectorAll<HTMLElement>('.ap-mrow__link')]
    const move = (by: 1 | -1) => () => {
      const list = rows()
      const at = list.indexOf(document.activeElement as HTMLElement)
      list[at < 0 ? 0 : Math.min(list.length - 1, Math.max(0, at + by))]?.focus()
    }
    const go = (params: Record<string, string | null>) => {
      const next = new URLSearchParams(route.value.query)
      for (const [k, v] of Object.entries(params)) if (v === null) next.delete(k); else next.set(k, v)
      navigate(href(`/meetings?${next.toString()}`), { replace: true })
    }
    return register([
      { id: 'meetings.j', keys: 'j', label: 'Next meeting in the list', group: 'Meetings', when: active, run: move(1) },
      { id: 'meetings.k', keys: 'k', label: 'Previous meeting in the list', group: 'Meetings', when: active, run: move(-1) },
      { id: 'meetings.v', keys: 'v', label: 'List or calendar', group: 'Meetings', when: active, run: () => go({ view: route.value.query.get('view') === 'calendar' ? null : 'calendar' }) },
      { id: 'meetings.prev', keys: '[', label: 'Calendar: the month before', group: 'Meetings', when: active, run: () => setMonth(m => shiftMonth(m, -1)) },
      { id: 'meetings.nextmonth', keys: ']', label: 'Calendar: the month after', group: 'Meetings', when: active, run: () => setMonth(m => shiftMonth(m, 1)) },
      {
        id: 'meetings.n', keys: 'n', label: 'A new recurring series', group: 'Meetings',
        when: () => active() && !api.context().data.value?.screen && !!meetingsApi.all().data.value,
        run: () => newSeries(meetingsApi.all().data.value!.levels),
      },
    ])
  }, [])

  const tab = (key: string, label: string) => (
    <Link key={key} to={href('/meetings', { level: key === 'all' ? null : key, view: view === 'calendar' ? 'calendar' : null })}
      class={`ap-tab${level === key ? ' is-current' : ''}`} aria-current={level === key ? 'page' : undefined} peek={false}>{label}</Link>
  )

  return (
    <div class="ap-view ap-meetings">
      <PageHead title="Meetings" sub={ctx?.screen ? 'Shared screen: private meetings are not shown' : 'Every level: the project, your flowie and each hive'}>
        <div class="ap-seg" role="group" aria-label="Show as">
          <Link to={href('/meetings', { level: level === 'all' ? null : level })} class={`ap-btn is-small${view === 'list' ? '' : ' is-quiet'}`} aria-current={view === 'list' ? 'page' : undefined} peek={false}>List</Link>
          <Link to={href('/meetings', { level: level === 'all' ? null : level, view: 'calendar' })} class={`ap-btn is-small${view === 'calendar' ? '' : ' is-quiet'}`} aria-current={view === 'calendar' ? 'page' : undefined} peek={false}>Calendar <Kbd keys="v" /></Link>
        </div>
      </PageHead>
      <Loading q={q} what="the meetings">
        {data => {
          const rows = byLevel(data.meetings, level)
          return (
            <>
              <NextBanner data={data} now={now} />
              <nav class="ap-tabs" aria-label="Meeting level">
                {tab('all', 'All')}
                {data.levels.map(l => tab(l.key, l.kind === 'project' ? 'Project' : l.name))}
              </nav>
              {view === 'calendar'
                ? <Calendar rows={rows} month={month} onMonth={setMonth} />
                : rows.length
                  ? <ul class="ap-mrows" aria-label="Meetings">{rows.map(r => <Row key={rowKey(r)} row={r} now={now} />)}</ul>
                  : <p class="ap-quiet">No meetings at this level yet. /neuroflow:meeting --new schedules one.</p>}
              <SeriesSection data={data} screen={!!ctx?.screen} />
            </>
          )
        }}
      </Loading>
      <Section label="People">
        <Loading q={pq} what="presence">{data => <People data={data} screen={!!ctx?.screen} />}</Loading>
      </Section>
      <DateDialog />
      <p class="ap-legend">
        <Kbd keys="j" /><Kbd keys="k" /> walk the list · <Kbd keys="enter" /> open · <Kbd keys="v" /> calendar · <Kbd keys="n" /> new series ·
        <Glyph name="current" /> now · <Glyph name="next" /> next · <Glyph name="not-started" /> upcoming · <Glyph name="warn" /> not closed · <Glyph name="visited" /> closed · <Glyph name="none" /> cancelled
      </p>
    </div>
  )
}
