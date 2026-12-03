// The lounge: a hive's chat, in rooms. Every message is one line in the writer's own file of the month
// (hive app/lounge/{room}/{YYYY-MM}/{handle}.jsonl), so two people never write the same file. New lines arrive
// live from the event stream; @handle mentions the person, who gets a notification. Without the live-sync
// consent a message waits for the person's push like any other hive change, and the lounge says so.

import { useEffect, useRef, useState } from 'preact/hooks'
import { describeError, postJson } from '../../api/client'
import { Glyph } from '../../design/Glyph'
import { href, navigate, route } from '../../router'
import { Link } from '../../shell/Link'
import { api } from '../../store/data'
import { onEvent } from '../../store/events'
import { requestPush } from '../../store/tasks'
import { toast } from '../../store/toasts'
import { LevelLabel, Loading, PageHead, Section } from '../parts'
import { pickHive, pickRoom, teamApi, hiveLevels } from './api'
import {
  chatLines, completeMention, mentionAt, mentionOptions, mentionsIn, mentionsMe, mergeMessages, segments,
} from './team-model'
import { when } from './time'
import type { ChatEvent, ChatMessage, PostResult, Room } from './types'
import './team.css'
import { dateFormat } from '../../lib/dates'

function MessageText({ text, handle }: { text: string; handle: string | null }) {
  return (
    <p class="ap-msg__text">
      {segments(text, handle).map((s, i) => (s.mention
        ? <span key={i} class={`ap-msg__mention${s.me ? ' is-me' : ''}`}>{s.text}</span>
        : <span key={i}>{s.text}</span>))}
    </p>
  )
}

function Messages({ room, handle }: { room: Room; handle: string | null }) {
  const list = useRef<HTMLDivElement>(null)
  const count = room.messages.length
  useEffect(() => {
    const el = list.current
    if (el) el.scrollTop = el.scrollHeight
  }, [count, room.room])
  if (!count) {
    return <p class="ap-empty">No messages in #{room.room} yet. Say hello: the first message starts the room.</p>
  }
  let lastDay = ''
  const dayWord = dateFormat('en', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  return (
    <div class="ap-msgs" ref={list} role="log" aria-live="polite" aria-label={`Messages in #${room.room}`} tabIndex={0}>
      <ol class="ap-msgs__list">
        {room.messages.flatMap(m => {
          const day = m.at.slice(0, 10)
          const rows = []
          if (day !== lastDay) {
            lastDay = day
            rows.push(<li key={`day-${day}`} class="ap-msgs__day"><span>{dayWord.format(new Date(m.at))}</span></li>)
          }
          const me = mentionsMe(m, handle)
          rows.push(
            <li key={m.id} class={`ap-msg${me ? ' is-mention' : ''}${m.by === handle ? ' is-own' : ''}`} data-msg={m.id}>
              <p class="ap-msg__head">
                <b class="ap-msg__by">{m.by}</b>
                <time class="ap-msg__at" dateTime={m.at}>{when(m.at)}</time>
                {me && <span class="ap-chip"><Glyph name="current" /> mentions you</span>}
              </p>
              <MessageText text={m.text} handle={handle} />
            </li>,
          )
          return rows
        })}
      </ol>
    </div>
  )
}

function Composer({ level, room, people, handle, onSent }: { level: string; room: string; people: string[]; handle: string | null; onSent: (r: PostResult) => void }) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [pick, setPick] = useState(0)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const partial = mentionAt(text, caret)
  const options = partial ? mentionOptions(people, partial.query, handle) : []

  const complete = (name: string) => {
    if (!partial) return
    const next = completeMention(text, partial.start, caret, name)
    // the field and its caret change now, not on the next frame: a key typed before a deferred caret moved it would
    // land where the caret was put back to, in the middle of the text
    const el = field.current
    if (el) {
      el.value = next.text
      el.focus()
      el.setSelectionRange(next.caret, next.caret)
    }
    setText(next.text)
    setCaret(next.caret)
  }

  const send = () => {
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    const q = teamApi.room(level, room)
    const temp: ChatMessage = { id: `local-${Date.now()}`, at: new Date().toISOString(), by: handle ?? 'you', text: body, mentions: mentionsIn(body, handle), month: '' }
    q.update(r => mergeMessages(r, [temp]))
    setText('')
    setCaret(0)
    postJson<PostResult>(`/api/lounge/${encodeURIComponent(room)}`, { level, text: body })
      .then(result => {
        q.update(r => mergeMessages({ ...r, messages: r.messages.filter(m => m.id !== temp.id) }, [result.message]))
        onSent(result)
      })
      .catch(error => {
        q.update(r => ({ ...r, messages: r.messages.filter(m => m.id !== temp.id) }))
        setText(body)
        toast(`Could not send: ${describeError(error)}`, { kind: 'error' })
      })
      .finally(() => setBusy(false))
  }

  return (
    <form class="ap-composer" onSubmit={e => { e.preventDefault(); send() }}>
      <label class="ap-sr" for="ap-composer-text">Message #{room}</label>
      <textarea
        id="ap-composer-text"
        ref={field}
        rows={2}
        value={text}
        placeholder={`Message #${room} · @ to mention someone`}
        aria-describedby="ap-composer-help"
        onInput={e => {
          const el = e.currentTarget as HTMLTextAreaElement
          setText(el.value)
          setCaret(el.selectionStart ?? el.value.length)
          setPick(0)
        }}
        onKeyUp={e => setCaret((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0)}
        onClick={e => setCaret((e.currentTarget as HTMLTextAreaElement).selectionStart ?? 0)}
        onKeyDown={e => {
          if (options.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setPick(p => (p + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
            return
          }
          if (options.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
            e.preventDefault()
            complete(options[Math.min(pick, options.length - 1)]!)
            return
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            send()
          }
        }}
      />
      {options.length > 0 && (
        <ul class="ap-composer__people" aria-label="Mention">
          {options.map((name, i) => (
            <li key={name}>
              <button type="button" class={`ap-chip is-button${i === pick ? ' is-on' : ''}`} onMouseDown={e => e.preventDefault()} onClick={() => complete(name)}>@{name}</button>
            </li>
          ))}
        </ul>
      )}
      <div class="ap-composer__foot">
        <p id="ap-composer-help" class="ap-quiet">Enter sends · Shift+Enter starts a new line · @ then Tab mentions</p>
        <button type="submit" class="ap-btn" disabled={busy || !text.trim()}>Send</button>
      </div>
    </form>
  )
}

export function Lounge(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const query = route.value.query
  const level = pickHive(ctx, query.get('hive'))
  const room = pickRoom(query.get('room'))
  const [lastSync, setLastSync] = useState<PostResult['sync'] | null>(null)
  const [newRoom, setNewRoom] = useState('')

  useEffect(() => {
    if (!level) return undefined
    return onEvent(event => {
      if (event.type !== 'chat') return
      const chat = event as unknown as ChatEvent
      const q = teamApi.room(level, room)
      const lines = chatLines(chat, level, room)
      if (lines === null) q.invalidate()
      else if (lines.length && q.data.value) q.update(r => mergeMessages(r, lines))
      if (chat.level === level && chat.room !== room) teamApi.lounge(level).invalidate()
    })
  }, [level, room])

  useEffect(() => setLastSync(null), [level, room])

  if (!ctx) return <div class="ap-view"><PageHead title="Lounge" /></div>
  if (!level) {
    return (
      <div class="ap-view ap-lounge">
        <PageHead title="Lounge" sub="Your team’s chat, in the hive." />
        <p class="ap-empty">No hive here. The lounge is a hive’s: join one with <span class="ap-mono">/neuroflow:hive --init</span> in Claude Code.</p>
      </div>
    )
  }
  const hives = ctx.hives
  const go = (params: Record<string, string>) => navigate(href('/lounge', { hive: level, room, ...params }))
  return (
    <div class="ap-view ap-lounge">
      <PageHead title="Lounge" sub="Your team’s chat. Each message is a line in your own file in the hive, so nothing you write can clash with anyone else’s." />
      {hives.length > 1 && (
        <nav class="ap-tabs" aria-label="Hives">
          {hiveLevels(ctx).map(h => (
            <Link key={h} to={href('/lounge', { hive: h })} class={`ap-tab${h === level ? ' is-current' : ''}`} aria-current={h === level ? 'page' : undefined}><LevelLabel level={h} /></Link>
          ))}
        </nav>
      )}
      <div class="ap-lounge__grid">
        <Section label="Rooms" class="ap-lounge__rooms">
          <Loading q={teamApi.lounge(level)} what="the rooms">
            {lounge => (
              <>
                <ul class="ap-rooms">
                  {[...lounge.rooms, ...(lounge.rooms.some(r => r.room === room) ? [] : [{ room, last: null, months: 0 }])].map(r => (
                    <li key={r.room}>
                      <Link to={href('/lounge', { hive: level, room: r.room })} class={`ap-room${r.room === room ? ' is-current' : ''}`} aria-current={r.room === room ? 'page' : undefined}>
                        <span>#{r.room}</span>
                        {r.last && <time class="ap-quiet" dateTime={r.last}>{when(r.last)}</time>}
                      </Link>
                    </li>
                  ))}
                </ul>
                <form class="ap-rooms__new" onSubmit={e => {
                  e.preventDefault()
                  const name = newRoom.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
                  if (!name) return
                  setNewRoom('')
                  go({ room: name })
                }}>
                  <label class="ap-field"><span class="ap-label">New room</span>
                    <input type="text" value={newRoom} placeholder="methods" maxLength={40} onInput={e => setNewRoom((e.currentTarget as HTMLInputElement).value)} />
                  </label>
                  <button type="submit" class="ap-btn is-quiet is-small">Open</button>
                </form>
              </>
            )}
          </Loading>
        </Section>
        <Section label={`#${room}`} class="ap-lounge__room">
          <Loading q={teamApi.room(level, room)} what="the messages">
            {data => <Messages room={data} handle={ctx.handle} />}
          </Loading>
          {lastSync === 'pending' && (
            <p class="ap-lounge__pending" role="status">
              <Glyph name="soon" /> <span>Live sync is off for this hive, so your message waits on this machine until you push it.</span>
              <button type="button" class="ap-btn is-quiet is-small" onClick={() => requestPush(level)}>Push now</button>
            </p>
          )}
          {ctx.screen
            ? <p class="ap-quiet">A shared screen shows the lounge without the message box.</p>
            : <Composer level={level} room={room} people={teamApi.lounge(level).data.value?.people ?? []} handle={ctx.handle} onSent={r => {
              setLastSync(r.sync)
              teamApi.lounge(level).invalidate()
            }} />}
        </Section>
      </div>
    </div>
  )
}
