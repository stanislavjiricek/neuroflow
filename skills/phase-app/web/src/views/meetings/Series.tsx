// Recurring meetings: the Series section (a series made or changed: its name, level, weekday, time,
// every one or two weeks, duration, room and programme) and the date dialog (open the date's meeting,
// another room or time for that date, cancel it with a reason, restore it). Every write runs
// meeting_series.py on the server; dates are local wall time, as meeting files are.

import { signal } from '@preact/signals'
import { useState } from 'preact/hooks'
import { Glyph } from '../../design/Glyph'
import { href, navigate } from '../../router'
import { Dialog } from '../../shell/Dialog'
import { Kbd } from '../../shell/Link'
import { api } from '../../store/data'
import { Section } from '../parts'
import { changeDate, meetingPath, saveSeries, type DateChange } from './data'
import { WEEKDAYS, iso, scheduleText, whenText } from './model'
import type { LevelKind, MeetingDetail, MeetingRow, MeetingsAll, Series, Weekday } from './types'

/** One date of a series, as the date dialog shows it. */
export interface DateTarget {
  level: string
  series: string
  date: string
  title: string
  start: string | null
  location: string | null
  cancelled: boolean
  reason: string | null
  file: string | null
}

export interface SeriesDraft {
  /** set when an existing series is edited */
  slug?: string
  level: string
  name: string
  weekday: Weekday
  time: string
  interval: number
  duration: number
  location: string
  agenda_template: string
  starts: string
}

export const dateFor = signal<DateTarget | null>(null)
export const seriesFor = signal<SeriesDraft | null>(null)
/** True while a series dialog holds the keys. */
export const seriesDialog = (): boolean => dateFor.value !== null || seriesFor.value !== null

export function dateOfRow(row: MeetingRow): DateTarget | null {
  if (!row.series || !row.occurrence) return null
  return {
    level: row.level, series: row.series, date: row.occurrence, title: row.title, start: row.start,
    location: row.location, cancelled: row.cancelled, reason: row.reason, file: row.file,
  }
}

export function dateOfDetail(d: MeetingDetail): DateTarget | null {
  if (!d.series || !d.occurrence) return null
  return {
    level: d.level, series: d.series, date: d.occurrence, title: d.title, start: d.start, location: d.location,
    cancelled: d.cancelled, reason: d.reason, file: d.file,
  }
}

/** A series' date opened: its meeting file is written once from the template, then the meeting opens. */
export async function openDate(t: DateTarget): Promise<void> {
  if (t.file) {
    navigate(href(meetingPath(t.level, t.file)))
    return
  }
  const result = await changeDate({ level: t.level, series: t.series, date: t.date, action: 'open' }, t.title)
  if (result?.file) navigate(href(meetingPath(t.level, result.file)))
}

/** A new series: at the team's hive when there is one, else the project, else the flowie. */
export function newSeries(levels: MeetingsAll['levels']): void {
  const level = levels.find(l => l.kind === 'hive') ?? levels.find(l => l.kind === 'project') ?? levels[0]
  if (!level) return
  seriesFor.value = {
    level: level.key, name: '', weekday: 'mon', time: '10:00', interval: 1, duration: 60, location: '',
    agenda_template: '', starts: iso(new Date()),
  }
}

export function editSeries(s: Series): void {
  seriesFor.value = {
    slug: s.slug, level: s.level, name: s.name, weekday: s.schedule.weekday, time: s.schedule.time,
    interval: s.schedule.interval, duration: s.duration, location: s.location ?? '', agenda_template: s.agenda_template,
    starts: s.schedule.starts,
  }
}

function whereName(l: { kind: LevelKind; name: string }): string {
  return l.kind === 'project' ? `This project (${l.name})` : l.kind === 'flowie' ? 'Your flowie (only you)' : `${l.name} (the team)`
}

// ── the Series section ────────────────────────────────────────────────────────────────────────
export function SeriesSection({ data, screen }: { data: MeetingsAll; screen: boolean }) {
  return (
    <Section label="Series" class="ap-mseries" aside={!screen && (
      <button type="button" class="ap-btn is-quiet is-small" onClick={() => newSeries(data.levels)}>New series <Kbd keys="n" /></button>
    )}>
      {data.series.length
        ? (
          <ul class="ap-mseries__list" aria-label="Recurring meetings">
            {data.series.map(s => (
              <li key={`${s.level}|${s.slug}`} data-series={s.slug}>
                <span class="ap-mseries__name">{s.name}</span>
                <span class="ap-mseries__facts">{scheduleText(s.schedule)} · {s.duration} min{s.location ? ` · ${s.location}` : ''} · {s.private && <span class="ap-sr">private: </span>}{s.level_name}</span>
                {!screen && <button type="button" class="ap-btn is-quiet is-small" aria-label={`Edit ${s.name}`} onClick={() => editSeries(s)}>Edit</button>}
              </li>
            ))}
          </ul>
        )
        : <p class="ap-quiet">No recurring meeting yet. A series puts its dates in the list and the calendar on its own; one date can be cancelled or moved, or get another room.</p>}
      <SeriesDialog levels={data.levels} />
    </Section>
  )
}

function SeriesDialog({ levels }: { levels: MeetingsAll['levels'] }) {
  const draft = seriesFor.value
  return (
    <Dialog open={draft !== null} onClose={() => (seriesFor.value = null)} label={draft?.slug ? 'Edit the series' : 'A new series'}
      class="ap-mseries-form" focus="#ap-series-name">
      {draft && <SeriesBody draft={draft} levels={levels} />}
    </Dialog>
  )
}

function SeriesBody({ draft, levels }: { draft: SeriesDraft; levels: MeetingsAll['levels'] }) {
  const [form, setForm] = useState<SeriesDraft>(draft)
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<SeriesDraft>) => setForm({ ...form, ...patch })
  const value = (e: Event) => (e.currentTarget as HTMLInputElement).value
  const close = () => (seriesFor.value = null)
  const submit = async (e: Event) => {
    e.preventDefault()
    if (!form.name.trim() || !form.time) return
    setBusy(true)
    const result = await saveSeries({
      level: form.level, ...(form.slug ? { slug: form.slug } : { starts: form.starts }), name: form.name.trim(),
      weekday: form.weekday, time: form.time, interval: form.interval, duration: form.duration, location: form.location.trim(),
      agenda_template: form.agenda_template,
    })
    setBusy(false)
    if (result) close()
  }
  return (
    <form class="ap-mtask__body" onSubmit={e => void submit(e)}>
      <h2 class="ap-h2">{draft.slug ? `Edit “${draft.name}”` : 'A new recurring meeting'}</h2>
      <p class="ap-quiet">Its dates show in the list and the calendar on their own. One date can be cancelled, moved or given another room from that date.</p>
      <label class="ap-field"><span class="ap-label">Name</span>
        <input id="ap-series-name" type="text" required maxLength={200} value={form.name} placeholder="Monday lab meeting" onInput={e => set({ name: value(e) })} />
      </label>
      <div class="ap-mtask__row">
        <label class="ap-field"><span class="ap-label">Where it lives</span>
          <select value={form.level} disabled={!!draft.slug} onChange={e => set({ level: value(e) })}>
            {levels.map(l => <option key={l.key} value={l.key}>{whereName(l)}</option>)}
          </select>
        </label>
        <label class="ap-field"><span class="ap-label">Weekday</span>
          <select value={form.weekday} onChange={e => set({ weekday: value(e) as Weekday })}>
            {WEEKDAYS.map(w => <option key={w.key} value={w.key}>{w.name}</option>)}
          </select>
        </label>
        <label class="ap-field"><span class="ap-label">Time</span>
          <input type="time" required value={form.time} onInput={e => set({ time: value(e) })} />
        </label>
      </div>
      <div class="ap-mtask__row">
        <label class="ap-field"><span class="ap-label">How often</span>
          <select value={String(form.interval)} onChange={e => set({ interval: Number(value(e)) })}>
            <option value="1">every week</option>
            <option value="2">every 2 weeks</option>
          </select>
        </label>
        <label class="ap-field"><span class="ap-label">Minutes</span>
          <input type="number" min={5} max={480} step={5} required value={form.duration} onInput={e => set({ duration: Number(value(e)) || 60 })} />
        </label>
        <label class="ap-field"><span class="ap-label">Room</span>
          <input type="text" maxLength={200} value={form.location} placeholder="Room 2.14 or a call link" onInput={e => set({ location: value(e) })} />
        </label>
        {!draft.slug && (
          <label class="ap-field"><span class="ap-label">From</span>
            <input type="date" required value={form.starts} onInput={e => set({ starts: value(e) })} />
          </label>
        )}
      </div>
      <label class="ap-field"><span class="ap-label">Programme (every date starts with it)</span>
        <textarea rows={6} maxLength={20000} value={form.agenda_template} placeholder={'### Updates\n### Papers\n- one paper each week\n### Tensions'}
          onInput={e => set({ agenda_template: (e.currentTarget as HTMLTextAreaElement).value })} />
      </label>
      {form.level.startsWith('hive:') && <p class="ap-quiet">A team series is saved here and waits for a push you confirm, unless everything in this hive goes live.</p>}
      <div class="ap-push__foot">
        <button type="button" class="ap-btn is-quiet" onClick={close}>Not now <Kbd keys="escape" /></button>
        <button type="submit" class="ap-btn is-strong" disabled={busy || !form.name.trim()}>{busy ? 'Saving…' : draft.slug ? 'Save the series' : 'Add the series'}</button>
      </div>
    </form>
  )
}

// ── one date ──────────────────────────────────────────────────────────────────────────────────
export function DateDialog() {
  const t = dateFor.value
  return (
    <Dialog open={t !== null} onClose={() => (dateFor.value = null)} label="One date of the series" class="ap-mdate" focus=".ap-mdate__first">
      {t && <DateBody t={t} />}
    </Dialog>
  )
}

function DateBody({ t }: { t: DateTarget }) {
  const screen = !!api.context().data.value?.screen
  const [room, setRoom] = useState(t.location ?? '')
  const [time, setTime] = useState(t.start?.slice(11, 16) ?? '')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const close = () => (dateFor.value = null)
  const run = async (action: DateChange['action'], extra: Partial<DateChange> = {}) => {
    setBusy(true)
    const result = await changeDate({ level: t.level, series: t.series, date: t.date, action, ...extra }, t.title)
    setBusy(false)
    if (result) close()
  }
  const value = (e: Event) => (e.currentTarget as HTMLInputElement).value
  return (
    <div class="ap-mtask__body">
      <h2 class="ap-h2">{t.title}</h2>
      <p class="ap-mdate__when">
        <span class="ap-mono">{whenText(t.start)}</span>
        {t.location && <span>{t.location}</span>}
        {t.cancelled && <span class="ap-mdate__cancelled"><Glyph name="none" /> cancelled{t.reason ? `: ${t.reason}` : ''}</span>}
      </p>
      {t.cancelled
        ? !screen && <button type="button" class="ap-btn is-strong ap-mdate__first" disabled={busy} onClick={() => void run('restore')}>Restore this date</button>
        : (
          <button type="button" class="ap-btn is-strong ap-mdate__first" disabled={busy}
            onClick={() => {
              close()
              void openDate(t)
            }}>{t.file ? 'Go to the meeting' : 'Open the meeting'}</button>
        )}
      {!screen && (
        <>
          <form class="ap-mdate__row" onSubmit={e => {
            e.preventDefault()
            void run('set', { location: room.trim() })
          }}>
            <label class="ap-field"><span class="ap-label">Room on this date</span>
              <input type="text" maxLength={200} value={room} onInput={e => setRoom(value(e))} />
            </label>
            <button type="submit" class="ap-btn" disabled={busy}>Save the room</button>
          </form>
          <form class="ap-mdate__row" onSubmit={e => {
            e.preventDefault()
            void run('set', { time })
          }}>
            <label class="ap-field"><span class="ap-label">Time on this date</span>
              <input type="time" required value={time} onInput={e => setTime(value(e))} />
            </label>
            <button type="submit" class="ap-btn" disabled={busy || !time}>Save the time</button>
          </form>
          {!t.cancelled && (
            <form class="ap-mdate__row" onSubmit={e => {
              e.preventDefault()
              void run('cancel', reason.trim() ? { reason: reason.trim() } : {})
            }}>
              <label class="ap-field"><span class="ap-label">Why it is cancelled (optional)</span>
                <input type="text" maxLength={200} value={reason} placeholder="Lab retreat" onInput={e => setReason(value(e))} />
              </label>
              <button type="submit" class="ap-btn" disabled={busy}>Cancel this date</button>
            </form>
          )}
          <p class="ap-quiet">Only this date changes; the series and its other dates stay as they are.</p>
        </>
      )}
      <div class="ap-push__foot">
        <button type="button" class="ap-btn is-quiet" onClick={close}>Close <Kbd keys="escape" /></button>
      </div>
    </div>
  )
}

/** The calendar's side panel for a series' date that has no meeting file yet. */
export function ChosenDate({ row }: { row: MeetingRow }) {
  const t = dateOfRow(row)
  if (!t) return null
  return (
    <div class="ap-cal__chosen">
      <span class="ap-label">{row.level_name} · {whenText(row.start)} · {row.minutes} min</span>
      <h3 class={`ap-cal__chosen-title${row.cancelled ? ' is-cancelled' : ''}`}>{row.title}</h3>
      {row.cancelled
        ? <p class="ap-quiet">Cancelled{row.reason ? `: ${row.reason}` : ''}.</p>
        : <p class="ap-quiet">{row.location ? `${row.location}. ` : ''}The programme of the series fills its agenda once it is opened.</p>}
      <div class="ap-live__buttons">
        {!row.cancelled && <button type="button" class="ap-btn is-small" onClick={() => void openDate(t)}>Open the meeting</button>}
        <button type="button" class="ap-btn is-quiet is-small" onClick={() => (dateFor.value = t)}>This date…</button>
      </div>
    </div>
  )
}
