// The projector: one team presentation of the whole meeting, over the whole window, for a room or a screen share.
// The facilitator clicks through it round by round: every agenda round is a slide with everything the meeting file
// holds under it (Updates one slide per person, with their name; Tensions one per tension; what does not fit goes on
// the next slide), then the open action items. The agenda ring shows the real rounds with their minutes. Follow-me:
// whoever presents moves everyone who follows. The privacy curtain (P) hides the person's own lines (a flowie task
// named in a team meeting); it starts closed, and on a shared screen (`--screen`) the server never sends them at all.
// The Claude button (I) takes a line during the meeting: `a:` an action item, `d:` a decision, `t:` a tension (the
// same writes as /meeting --live), or a question for Claude about the slide.

import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Glyph } from '../../design/Glyph'
import { AgendaRing } from '../../design/rings'
import { href, navigate, route } from '../../router'
import { Dialog } from '../../shell/Dialog'
import { register } from '../../shell/keys'
import { Kbd, Link } from '../../shell/Link'
import { api } from '../../store/data'
import { toast } from '../../store/toasts'
import { openAsk } from '../ai/AiLayer'
import { Loading } from '../parts'
import { following, meetingPath, sendLive } from './data'
import { meetingDialog, useMeeting, useSteps } from './Meeting'
import { useNow } from './Meetings'
import { countdownText, parseShorthand, secondsUntil, whenText } from './model'
import { roundPlace, roundRing, slidesOf, type Slide } from './slides'
import type { Block, LiveState } from './types'
import './meetings.css'

/** The curtain: closed (private items hidden) unless the person opens it with P. */
export const curtain = signal(true)
/** The Claude prompt of the projector: open or not. */
export const projectorPrompt = signal(false)

const KIND = { round: 'Round', person: 'Update', tension: 'Tension', action: 'Action items' } as const

/** A presenter on the meeting page shares a stop (`u12`, `t15`, `a30`): here, the slide that holds that line. */
export function slideForItem(slides: Slide[], item: string | undefined): string | undefined {
  if (!item || slides.some(s => s.id === item)) return item
  // a tension of tensions.md (t-…) has no line: its slide carries its id
  if (/^t-[0-9a-f]{8}$/.test(item)) return slides.find(s => s.id.endsWith(`-${item}`) && s.part === 1)?.id ?? item
  const m = /^[uta](\d+)$/.exec(item)
  if (!m) return item
  const line = Number(m[1])
  return slides.find(s => s.blocks.some(b => b.line === line) || s.id.endsWith(`-t${line}`))?.id ?? item
}

function BlockView({ b }: { b: Block }) {
  if (b.type === 'table' && b.rows?.length) {
    const [head, ...body] = b.rows
    return (
      <table class="ap-slide__table">
        <thead><tr>{head!.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
        <tbody>{body.map((row, r) => <tr key={r}>{row.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody>
      </table>
    )
  }
  if (b.type === 'heading') return <p class="ap-slide__sub">{b.text}</p>
  if (b.type === 'bold') return <p class="ap-slide__bold">{b.text}</p>
  if (b.type === 'bullet') {
    return (
      <p class={`ap-slide__bullet${b.done ? ' is-done' : ''}`} style={{ marginInlineStart: `${(b.depth ?? 0) * 1.4}em` }}>
        <span aria-hidden="true">{b.done ? '✓' : '·'}</span>
        <span>{b.text}{b.ref && <span class="ap-slide__ref ap-mono"> {b.ref}{b.column ? ` · in ${b.column}` : ''}</span>}</span>
      </p>
    )
  }
  return <p class="ap-slide__para">{b.text}</p>
}

function ClaudePrompt({ level, file, slide, canLive }: { level: string; file: string; slide: Slide | null; canLive: boolean }) {
  const [text, setText] = useState('')
  const close = () => {
    projectorPrompt.value = false
    setText('')
  }
  const submit = (e: Event) => {
    e.preventDefault()
    const parsed = parseShorthand(text)
    if (!parsed || !('text' in parsed)) return
    if (parsed.kind !== 'note' && canLive) {
      void sendLive(level, file, parsed.kind, { text: parsed.text }).then(r => {
        if (r) toast(`${parsed.kind === 'action' ? 'Action item' : parsed.kind === 'decision' ? 'Decision' : 'Tension'} added to the meeting${r.sync === 'pending' ? ': it waits for a push you confirm' : ''}`)
      })
      close()
      return
    }
    close()
    openAsk(parsed.kind === 'note' ? parsed.text : text.trim(), slide
      ? { kind: 'stop', id: `${file}#${slide.id}`, title: slide.title.slice(0, 300), level }
      : undefined)
  }
  return (
    <Dialog open={projectorPrompt.value} onClose={close} label="Claude in the meeting" focus="#ap-projector-prompt">
      <form class="ap-projector__prompt" onSubmit={submit}>
        <label class="ap-field">
          <span class="ap-label">{canLive ? 'a: action · d: decision · t: tension · or ask Claude' : 'Ask Claude about this slide'}</span>
          <input id="ap-projector-prompt" type="text" value={text} maxLength={1000} autoComplete="off"
            placeholder={canLive ? 'a: Book the room → @handle due:2026-12-05' : 'Make tasks from these updates'}
            onInput={e => setText((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <div class="ap-projector__prompt-buttons">
          <button type="button" class="ap-btn is-quiet is-small" onClick={close}>Cancel</button>
          <button type="submit" class="ap-btn is-small" disabled={!text.trim()}>Send <Kbd keys="enter" /></button>
        </div>
      </form>
    </Dialog>
  )
}

export function Projector({ peek = false }: { peek?: boolean }) {
  const { level, file, q, detail, live } = useMeeting()
  const ctx = api.context().data.value
  const screen = !!ctx?.screen || !!detail?.screen
  const closed = curtain.value || screen
  const slides = detail ? slidesOf(detail, closed) : []
  const mapped: LiveState | undefined = live?.position ? { ...live, position: { ...live.position, item: slideForItem(slides, live.position.item) ?? live.position.item } } : live
  const { stops, current, following: isFollowing, move } = useSteps(detail, mapped, slides)
  const now = useNow(1000)
  const latest = useRef({ move, level, file, screen })
  /** set once its keys are registered: j, k and the rest answer from then on */
  const [keysOn, setKeysOn] = useState(false)
  latest.current = { move, level, file, screen }

  useEffect(() => {
    if (peek) return
    const active = () => !meetingDialog() && !projectorPrompt.value && route.value.name === 'projector'
    const back = () => navigate(href(meetingPath(latest.current.level, latest.current.file)))
    const unregister = register([
      { id: 'projector.j', keys: 'j', label: 'Next slide', group: 'Meetings', when: active, run: () => latest.current.move(1) },
      { id: 'projector.right', keys: 'arrowright', label: 'Next slide', group: 'Meetings', when: active, run: () => latest.current.move(1), listed: false },
      { id: 'projector.space', keys: 'space', label: 'Next slide', group: 'Meetings', when: active, run: () => latest.current.move(1), listed: false },
      { id: 'projector.k', keys: 'k', label: 'Previous slide', group: 'Meetings', when: active, run: () => latest.current.move(-1) },
      { id: 'projector.left', keys: 'arrowleft', label: 'Previous slide', group: 'Meetings', when: active, run: () => latest.current.move(-1), listed: false },
      { id: 'projector.p', keys: 'p', label: 'Privacy curtain: hide or show your own items', group: 'Meetings', when: active, run: () => { curtain.value = !curtain.value } },
      { id: 'projector.f', keys: 'f', label: 'Follow the presenter', group: 'Meetings', when: active, run: () => { following.value = !following.value } },
      { id: 'projector.i', keys: 'i', label: 'Claude: an action item, a decision, a tension or a question', group: 'Meetings', when: () => active() && !latest.current.screen, run: () => { projectorPrompt.value = true } },
      { id: 'projector.escape', keys: 'escape', label: 'Leave the projector', group: 'Meetings', when: active, run: back },
    ])
    setKeysOn(true)
    return () => {
      unregister()
      setKeysOn(false)
    }
  }, [])

  const at = stops.findIndex(s => s.id === current)
  const slide = at >= 0 ? stops[at]! : null
  const upNext = stops.slice(at + 1, at + 4)
  const startedAt = live?.started ? new Date(live.started) : null
  const elapsed = startedAt ? Math.max(0, (now.getTime() - startedAt.getTime()) / 60000) : 0
  const s = detail ? secondsUntil(detail.start, now) : null
  const place = slide ? roundPlace(stops, slide) : null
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
              <div class="ap-projector__now" aria-live="polite" data-slide={slide?.id}>
                {slide
                  ? (
                    <>
                      <span class="ap-projector__kind">
                        {slide.kind === 'action' ? KIND.action : `${place!.at}. ${slide.heading}`}
                        {slide.kind === 'tension' && ' · tension'}
                        {slide.parts > 1 && ` · ${slide.part} of ${slide.parts}`}
                        {` · slide ${at + 1} of ${stops.length}`}
                      </span>
                      <h2 class={`ap-projector__text${slide.kind === 'round' || slide.kind === 'action' ? '' : ' is-item'}`}>{slide.title}</h2>
                      {slide.blocks.length > 0 && <div class="ap-slide">{slide.blocks.map(b => <BlockView key={`${b.line}-${b.text}`} b={b} />)}</div>}
                      {((slide.owner && !slide.title.includes(`@${slide.owner}`)) || slide.ref) && slide.kind !== 'person' && (
                        <p class="ap-projector__meta">
                          {slide.owner && !slide.title.includes(`@${slide.owner}`) && <span>@{slide.owner}</span>}
                          {slide.ref && <span class="ap-mono">{slide.ref}{slide.column ? ` · in ${slide.column}` : ''}</span>}
                        </p>
                      )}
                    </>
                  )
                  : <p class="ap-projector__text is-quiet">{stops.length ? 'Press J or → to begin.' : 'No agenda yet.'}</p>}
              </div>
              <div class="ap-projector__side">
                {stops.length > 0 && <AgendaRing items={roundRing(stops, d.rounds ?? [], d.minutes, current)} elapsed={elapsed} size={260} label="Agenda" />}
                {upNext.length > 0 && (
                  <ol class="ap-projector__next" aria-label="Coming up">
                    {upNext.map(n => <li key={n.id}><span class="ap-label">{KIND[n.kind]}</span> {n.title}</li>)}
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
                  {live.presenter === live.me ? 'You present: others who follow see this slide' : isFollowing ? `Following @${live.presenter}` : `@${live.presenter} presents: F to follow`}
                </span>
              )}
              {!screen && (
                <button type="button" class="ap-btn is-quiet is-small ap-projector__claude" onClick={() => (projectorPrompt.value = true)}>
                  Claude <Kbd keys="i" />
                </button>
              )}
              <span class="ap-projector__keys"><Kbd keys="j" /><Kbd keys="k" /> move · <Kbd keys="f" /> follow · <Link to={href(meetingPath(d.level, d.file))} class="ap-projector__leave">Leave <Kbd keys="escape" /></Link></span>
            </footer>
            {!screen && <ClaudePrompt level={d.level} file={d.file} slide={slide} canLive={d.can_live && !d.closed} />}
            <p class="ap-sr">{stops.length} slides</p>
          </>
        )}
      </Loading>
    </div>
  )
}
