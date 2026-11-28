// The hive tabs of Lab ops: the slot planner (a week of bookings per resource, double bookings marked,
// booking a slot, a participant slot that also schedules the code), resources and consumables, and the
// people (who may run what, onboarding paths, the departure radar). Every write waits for the push.

import { useState } from 'preact/hooks'
import { lab, labWrite as send, type LabHive as Hive, type LabOverview } from '../../api/lab'
import { Glyph } from '../../design/Glyph'
import { todayIso } from '../../lib/dates'
import { href, route } from '../../router'
import { Link } from '../../shell/Link'
import { Loading, Section } from '../parts'
import { bookingsOn, dayLabel, plusDays, timeRange, weekDays, weekStart } from './lab-model'
import { NoHive, State, hiveOf, labWrite } from './shared'

function useHive(data: LabOverview, window?: { from: string; to: string }) {
  const level = hiveOf(data, route.value.query.get('level'))
  return { level, q: level ? lab.hive(level, window?.from, window?.to) : null }
}

function HiveSwitch({ data, level, tab }: { data: LabOverview; level: string; tab: string }) {
  if (data.hives.length < 2) return null
  return (
    <p class="ap-lab-hives">
      {data.hives.map(h => (
        <Link key={h.key} to={href('/lab', { tab, level: h.key })} class={`ap-chip${h.key === level ? ' is-on' : ''}`} aria-current={h.key === level ? 'page' : undefined}>{h.name}</Link>
      ))}
    </p>
  )
}

// ── slots ──────────────────────────────────────────────────────────────────────────────────

export function Slots({ data }: { data: LabOverview }) {
  const week = weekStart(route.value.query.get('week') ?? todayIso())
  const days = weekDays(week)
  const { level, q } = useHive(data, { from: days[0]!, to: days[6]! })
  if (!level || !q) return <NoHive />
  return (
    <Loading q={q} what="the bookings">
      {hive => (
        <div class="ap-lab-slots">
          <HiveSwitch data={data} level={level} tab="slots" />
          <div class="ap-lab-week">
            <Link to={href('/lab', { tab: 'slots', level: route.value.query.get('level'), week: plusDays(week, -7) })} class="ap-btn is-small is-quiet">Previous week</Link>
            <span class="ap-lab-week__label">Week of {days[0]} · {hive.name}</span>
            <Link to={href('/lab', { tab: 'slots', level: route.value.query.get('level'), week: plusDays(week, 7) })} class="ap-btn is-small is-quiet">Next week</Link>
          </div>
          {hive.conflicts.length > 0 && (
            <Section label="Double bookings">
              <ul class="ap-lab-clashes">
                {hive.conflicts.map(c => {
                  const who = hive.bookings.filter(b => c.ids.includes(b.id)).map(b => b.by)
                  return <li key={c.ids.join('-')}><State glyph="warn" warn word={<>double booked: {nameOf(hive, c.resource)}, {c.start.slice(0, 10)} {timeRange(c)} ({who.join(' and ')})</>} /></li>
                })}
              </ul>
              <p class="ap-quiet">Two bookings arrived through a merge. Whoever gives way cancels their own booking.</p>
            </Section>
          )}
          <div class="ap-tablewrap">
            <table class="ap-table ap-lab-planner">
              <caption class="ap-sr">Bookings per resource, {days[0]} to {days[6]}</caption>
              <thead><tr><th scope="col">Resource</th>{days.map((d, i) => <th key={d} scope="col" class={d === todayIso() ? 'is-today' : undefined}>{dayLabel(d, i)}</th>)}</tr></thead>
              <tbody>
                {hive.resources.map(r => (
                  <tr key={r.id}>
                    <th scope="row">{r.name}</th>
                    {days.map(d => (
                      <td key={d}>
                        {bookingsOn(hive.bookings, r.id, d).map(b => (
                          <div key={b.id} class={`ap-lab-booking${b.conflict ? ' is-conflict' : ''}${b.mine ? ' is-mine' : ''}`}>
                            <span class="ap-mono">{timeRange(b)}</span>
                            <span>{b.kind === 'session' ? 'session' : b.purpose ?? 'booked'} · {b.by}</span>
                            {b.conflict && <State glyph="warn" warn word="double booked" />}
                            {b.mine && <button type="button" class="ap-btn is-small is-quiet" aria-label={`Cancel your booking of ${r.name}, ${timeRange(b)}`}
                              onClick={() => void labWrite(send.cancel(level, b.id), `Cancelled ${r.name} ${timeRange(b)}`, level)}>Cancel</button>}
                          </div>
                        ))}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <BookForm data={data} hive={hive} level={level} day={days.includes(todayIso()) ? todayIso() : days[0]!} />
        </div>
      )}
    </Loading>
  )
}

function nameOf(hive: Hive, id: string): string {
  return hive.resources.find(r => r.id === id)?.name ?? id
}

function BookForm({ data, hive, level, day }: { data: LabOverview; hive: Hive; level: string; day: string }) {
  const codes = (data.project?.roster ?? []).filter(r => r.status !== 'withdrawn' && r.status !== 'excluded')
  const [resource, setResource] = useState(hive.resources[0]?.id ?? '')
  const [date, setDate] = useState(day)
  const [from, setFrom] = useState('09:00')
  const [to, setTo] = useState('11:00')
  const [code, setCode] = useState('')
  const [purpose, setPurpose] = useState('')
  if (data.screen) return null
  const book = () => void labWrite(send.book({ level, resource, start: `${date}T${from}`, end: `${date}T${to}`, ...(code ? { code } : {}), ...(purpose.trim() ? { purpose: purpose.trim() } : {}) }),
    code ? `Booked ${nameOf(hive, resource)} for ${code}` : `Booked ${nameOf(hive, resource)}`, level)
  return (
    <Section label="Book a slot">
      <form class="ap-lab-form" onSubmit={e => { e.preventDefault(); book() }}>
        <label class="ap-field"><span class="ap-label">Resource</span>
          <select value={resource} onChange={e => setResource((e.currentTarget as HTMLSelectElement).value)}>
            {hive.resources.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <label class="ap-field"><span class="ap-label">Day</span><input type="date" value={date} onInput={e => setDate((e.currentTarget as HTMLInputElement).value)} /></label>
        <label class="ap-field"><span class="ap-label">From</span><input type="time" value={from} onInput={e => setFrom((e.currentTarget as HTMLInputElement).value)} /></label>
        <label class="ap-field"><span class="ap-label">To</span><input type="time" value={to} onInput={e => setTo((e.currentTarget as HTMLInputElement).value)} /></label>
        <label class="ap-field"><span class="ap-label">Participant</span>
          <select value={code} onChange={e => setCode((e.currentTarget as HTMLSelectElement).value)}>
            <option value="">none (not a session)</option>
            {codes.map(r => <option key={r.code} value={r.code}>{r.code}</option>)}
          </select>
        </label>
        <label class="ap-field is-wide"><span class="ap-label">Purpose</span><input type="text" value={purpose} placeholder="pilot, bench test…" onInput={e => setPurpose((e.currentTarget as HTMLInputElement).value)} /></label>
        <button type="submit" class="ap-btn">Book</button>
      </form>
      <p class="ap-quiet">A resource that needs a sign-off books only for people who have it. A participant slot schedules the code in the project; the hive's booking names the project, never the code.</p>
    </Section>
  )
}

// ── resources ──────────────────────────────────────────────────────────────────────────────

export function Resources({ data }: { data: LabOverview }) {
  const { level, q } = useHive(data)
  if (!level || !q) return <NoHive />
  const labels = (hive: Hive) => Object.fromEntries(hive.competences.map(c => [c.id, c.label]))
  return (
    <Loading q={q} what="the resources">
      {hive => (
        <div class="ap-lab-grid">
          <HiveSwitch data={data} level={level} tab="resources" />
          <Section label={`Resources · ${hive.name}`}>
            {hive.resources.length === 0 ? <p class="ap-quiet">No resources yet: they are listed in the hive's app/resources.json.</p> : (
              <ul class="ap-lab-list">
                {hive.resources.map(r => (
                  <li key={r.id}>
                    <span class="ap-lab-list__title">{r.name}</span>
                    <span class="ap-quiet">{r.kind ?? 'resource'}</span>
                    <span>{r.needs.length ? <>needs a sign-off: {r.needs.map(n => labels(hive)[n] ?? n).join(', ')}</> : <span class="ap-quiet">no sign-off needed</span>}</span>
                    <span class="ap-quiet">{r.keeper ? `kept by ${r.keeper}` : ''}</span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
          <Section label="Consumables">
            {hive.consumables.length === 0 ? <p class="ap-quiet">No consumables tracked.</p> : (
              <div class="ap-tablewrap">
                <table class="ap-table">
                  <thead><tr><th scope="col">Item</th><th scope="col">In stock</th><th scope="col">State</th><th scope="col"><span class="ap-sr">Change</span></th></tr></thead>
                  <tbody>
                    {hive.consumables.map(c => (
                      <tr key={c.id}>
                        <th scope="row">{c.name}</th>
                        <td class="ap-num">{c.stock} {c.unit ?? ''}</td>
                        <td>{c.is_low ? <State glyph="warn" warn word={`low (reorder at ${c.low})`} /> : <State glyph="visited" word="in stock" />}</td>
                        <td class="ap-lab-actions">
                          {!data.screen && <>
                            <button type="button" class="ap-btn is-small is-quiet" aria-label={`Used 1: ${c.name}`} onClick={() => void labWrite(send.consumable(level, c.id, -1), `${c.name}: one used`, level)}>Used 1</button>
                            <button type="button" class="ap-btn is-small is-quiet" aria-label={`Restock 1: ${c.name}`} onClick={() => void labWrite(send.consumable(level, c.id, 1), `${c.name}: one restocked`, level)}>Restock 1</button>
                          </>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </div>
      )}
    </Loading>
  )
}

// ── people ─────────────────────────────────────────────────────────────────────────────────

export function People({ data }: { data: LabOverview }) {
  const { level, q } = useHive(data)
  if (!level || !q) return <NoHive />
  return (
    <Loading q={q} what="the people of the lab">
      {hive => (
        <div class="ap-lab-grid">
          <HiveSwitch data={data} level={level} tab="people" />
          <Section label="Who may run what">
            <p class="ap-quiet">A sign-off comes from someone else, never from yourself. This is a list of qualifications, not a measure of anyone.</p>
            <div class="ap-tablewrap">
              <table class="ap-table ap-lab-matrix">
                <thead><tr><th scope="col">Person</th>{hive.competences.map(c => <th key={c.id} scope="col">{c.label}</th>)}</tr></thead>
                <tbody>
                  {hive.people.map(p => (
                    <tr key={p}>
                      <th scope="row">{p}{p === hive.handle ? <span class="ap-quiet"> (you)</span> : null}</th>
                      {hive.competences.map(c => {
                        const s = hive.matrix[p]?.[c.id]
                        const granted = !!s?.granted
                        return (
                          <td key={c.id}>
                            <span class="ap-lab-cell">
                              {granted ? <State glyph="visited" word={`signed off by ${s!.by}`} /> : <State glyph="not-started" word="not yet" />}
                              {!data.screen && p !== hive.handle && (
                                <button type="button" class="ap-btn is-small is-quiet" aria-label={`${granted ? 'Withdraw' : 'Sign off'} ${c.label} for ${p}`}
                                  onClick={() => void labWrite(send.competence(level, p, c.id, !granted), `${granted ? 'Withdrew' : 'Signed off'} ${c.label} for ${p}`, level)}>
                                  {granted ? 'Withdraw' : 'Sign off'}
                                </button>
                              )}
                            </span>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          <Section label="Onboarding">
            {hive.onboarding.length === 0 ? <p class="ap-quiet">No onboarding path yet.</p> : hive.onboarding.map(path => (
              <div key={path.id} class="ap-lab-path">
                <h3 class="ap-lab-path__title">{path.title} <span class="ap-quiet ap-mono">{path.steps.filter(s => s.done).length}/{path.steps.length} yours done</span></h3>
                <ul>
                  {path.steps.map(s => (
                    <li key={s.id}>
                      <label class="ap-lab-check">
                        <input type="checkbox" checked={s.done} disabled={data.screen}
                          onChange={e => void labWrite(send.onboarding(level, path.id, s.id, (e.currentTarget as HTMLInputElement).checked), `${s.title}: ${(e.currentTarget as HTMLInputElement).checked ? 'done' : 'open again'}`, level)} />
                        <span>{s.title}</span>
                        {s.competence && <span class="ap-quiet"> · leads to a sign-off</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </Section>
          <Section label="Departure radar">
            {hive.departures.length === 0 ? <p class="ap-quiet">Nobody is leaving in the next 90 days.</p> : (
              <ul class="ap-lab-departures">
                {hive.departures.map(d => (
                  <li key={d.handle}>
                    <p class="ap-lab-departures__who"><Glyph name={d.days <= 14 ? 'warn' : 'soon'} /> <b>{d.handle}</b> leaves on <span class="ap-mono">{d.date}</span>, in {d.days} days: to hand over</p>
                    <dl class="ap-lab-handover">
                      <div><dt>Open tasks</dt><dd>{d.tasks.length ? d.tasks.map(t => t.title).join(' · ') : 'none'}</dd></div>
                      <div><dt>Only they are signed off for</dt><dd>{d.sole.length ? d.sole.join(', ') : 'nothing'}</dd></div>
                      <div><dt>They keep</dt><dd>{d.keeps.length ? d.keeps.join(', ') : 'nothing'}</dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}
    </Loading>
  )
}
