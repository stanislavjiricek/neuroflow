// The projector: one meeting in large type over the whole window, for a room or a screen share. The
// current item fills the screen; the agenda ring and the timer sit beside it. Follow-me: whoever
// presents moves everyone who follows. The privacy curtain (P) hides the person's own items (a
// flowie task named in a team meeting); it starts closed, and on a shared screen (`--screen`) the
// server never sends those items at all.

import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Glyph } from '../../design/Glyph'
import { AgendaRing } from '../../design/rings'
import { href, navigate, route } from '../../router'
import { register } from '../../shell/keys'
import { Kbd, Link } from '../../shell/Link'
import { api } from '../../store/data'
import { Loading } from '../parts'
import { following, meetingPath } from './data'
import { meetingDialog, useMeeting, useStops } from './Meeting'
import { useNow } from './Meetings'
import { agendaItems, countdownText, curtained, secondsUntil, whenText } from './model'
import './meetings.css'

/** The curtain: closed (private items hidden) unless the person opens it with P. */
export const curtain = signal(true)

const KIND = { update: 'Update', tension: 'Tension', action: 'Action item' } as const

export function Projector({ peek = false }: { peek?: boolean }) {
  const { level, file, q, detail, live } = useMeeting()
  const ctx = api.context().data.value
  const screen = !!ctx?.screen || !!detail?.screen
  const closed = curtain.value || screen
  const { stops, current, following: isFollowing, move } = useStops(detail, live, closed)
  const now = useNow(1000)
  const latest = useRef({ move, level, file })
  /** set once its keys are registered: j, k and the rest answer from then on */
  const [keysOn, setKeysOn] = useState(false)
  latest.current = { move, level, file }

  useEffect(() => {
    if (peek) return
    const active = () => !meetingDialog() && route.value.name === 'projector'
    const back = () => navigate(href(meetingPath(latest.current.level, latest.current.file)))
    const unregister = register([
      { id: 'projector.j', keys: 'j', label: 'Next item', group: 'Meetings', when: active, run: () => latest.current.move(1) },
      { id: 'projector.right', keys: 'arrowright', label: 'Next item', group: 'Meetings', when: active, run: () => latest.current.move(1), listed: false },
      { id: 'projector.space', keys: 'space', label: 'Next item', group: 'Meetings', when: active, run: () => latest.current.move(1), listed: false },
      { id: 'projector.k', keys: 'k', label: 'Previous item', group: 'Meetings', when: active, run: () => latest.current.move(-1) },
      { id: 'projector.left', keys: 'arrowleft', label: 'Previous item', group: 'Meetings', when: active, run: () => latest.current.move(-1), listed: false },
      { id: 'projector.p', keys: 'p', label: 'Privacy curtain: hide or show your own items', group: 'Meetings', when: active, run: () => { curtain.value = !curtain.value } },
      { id: 'projector.f', keys: 'f', label: 'Follow the presenter', group: 'Meetings', when: active, run: () => { following.value = !following.value } },
      { id: 'projector.escape', keys: 'escape', label: 'Leave the projector', group: 'Meetings', when: active, run: back },
    ])
    setKeysOn(true)
    return () => {
      unregister()
      setKeysOn(false)
    }
  }, [])

  const at = stops.findIndex(s => s.id === current)
  const stop = at >= 0 ? stops[at] : null
  const upNext = stops.slice(at + 1, at + 4)
  const startedAt = live?.started ? new Date(live.started) : null
  const elapsed = startedAt ? Math.max(0, (now.getTime() - startedAt.getTime()) / 60000) : 0
  const s = detail ? secondsUntil(detail.start, now) : null
  return (
    <div class="ap-view ap-projector" role="region" aria-label="Projector" data-keys={keysOn ? 'on' : undefined}>
      <Loading q={q} what="the meeting">
        {d => (
          <>
            <header class="ap-projector__head">
              <h1 class="ap-projector__title">{d.title}</h1>
              <p class="ap-projector__facts">
                <span>{whenText(d.start)}</span>
                {d.location && <span>{d.location}</span>}
                <span>{d.level_name}</span>
                {s !== null && s > 0 && <span role="timer" aria-live="off">starts {countdownText(s)}</span>}
                {startedAt && <span role="timer" aria-live="off">{Math.floor(elapsed)} of {d.minutes} min</span>}
              </p>
            </header>
            <div class="ap-projector__stage">
              <div class="ap-projector__now" aria-live="polite">
                {stop
                  ? (
                    <>
                      <span class="ap-projector__kind">{KIND[stop.kind]} {at + 1} of {stops.length}</span>
                      <p class="ap-projector__text">{stop.kind === 'action' ? stop.title ?? stop.text : stop.text}</p>
                      <p class="ap-projector__meta">
                        {stop.owner && <span>@{stop.owner}</span>}
                        {stop.ref && <span class="ap-mono">{stop.ref}{stop.column ? ` · in ${stop.column}` : ''}</span>}
                        {stop.due && <span class="ap-mono">due {stop.due}</span>}
                      </p>
                    </>
                  )
                  : <p class="ap-projector__text is-quiet">{stops.length ? 'Press J or → to begin.' : 'No agenda items.'}</p>}
              </div>
              <div class="ap-projector__side">
                {stops.length > 0 && <AgendaRing items={agendaItems(stops, d.minutes, current)} elapsed={elapsed} size={260} label="Agenda" />}
                {upNext.length > 0 && (
                  <ol class="ap-projector__next" aria-label="Coming up">
                    {upNext.map(n => <li key={n.id}><span class="ap-label">{KIND[n.kind]}</span> {n.kind === 'action' ? n.title ?? n.text : n.text}</li>)}
                  </ol>
                )}
              </div>
            </div>
            <footer class="ap-projector__foot">
              <span class={`ap-projector__curtain${closed ? ' is-closed' : ''}`}>
                <Glyph name={closed ? 'visited' : 'not-started'} />
                {screen ? 'Shared screen: nothing private is sent here' : closed ? 'Curtain closed: your own items hidden' : 'Curtain open: your own items shown'}
                {!screen && <Kbd keys="p" />}
              </span>
              {live?.presenter && (
                <span class="ap-projector__follow">
                  <Glyph name={isFollowing ? 'next' : 'none'} />
                  {live.presenter === live.me ? 'You present: others who follow see this item' : isFollowing ? `Following @${live.presenter}` : `@${live.presenter} presents: F to follow`}
                </span>
              )}
              <span class="ap-projector__keys"><Kbd keys="j" /><Kbd keys="k" /> move · <Kbd keys="f" /> follow · <Link to={href(meetingPath(d.level, d.file))} class="ap-projector__leave">Leave <Kbd keys="escape" /></Link></span>
            </footer>
            <p class="ap-sr">{curtained(d.stops, closed).length} items shown</p>
          </>
        )}
      </Loading>
    </div>
  )
}
