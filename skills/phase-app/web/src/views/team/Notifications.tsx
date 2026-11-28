// The notification center: what this window noticed while it was open (mentions, assignments, meetings about
// to start, glia failures, conflicts, chat), newest first, each leading to where it happened; and the settings.

import { useEffect } from 'preact/hooks'
import { Glyph, type GlyphName } from '../../design/Glyph'
import { Link } from '../../shell/Link'
import { PageHead, Section } from '../parts'
import { askAttr } from '../ai/ask-object'
import { NotificationSettings } from './NotificationSettings'
import { center, clearCenter, markAllRead } from './notify'
import { KIND_LABEL } from './team-model'
import { when } from './time'
import type { NotifyKind } from './types'
import './team.css'

export const KIND_GLYPH: Record<NotifyKind, GlyphName> = {
  assigned: 'next', mention: 'current', meeting: 'soon', glia: 'warn', conflict: 'warn', chat: 'none',
}

export function Notifications(_: { peek?: boolean }) {
  const items = center.value
  useEffect(() => {
    // what the person has seen here counts as read once they leave the page
    return () => markAllRead()
  }, [])
  return (
    <div class="ap-view ap-notifications">
      <PageHead title="Notifications" sub="What this window noticed while it was open. Nothing here is stored or shared." >
        {items.length > 0 && <button type="button" class="ap-btn is-quiet is-small" onClick={clearCenter}>Clear the list</button>}
      </PageHead>
      <Section label={`Recent${items.length ? ` · ${items.length}` : ''}`}>
        {items.length === 0
          ? <p class="ap-empty">Nothing yet. Mentions, cards given to you, meetings about to start, glia failures and conflicts show up here.</p>
          : (
            <ul class="ap-notelist">
              {items.map(n => (
                <li key={n.id} class={`ap-note${n.read ? '' : ' is-new'}`} data-ask={askAttr({ kind: 'item', id: n.id, title: n.title })}>
                  <Glyph name={KIND_GLYPH[n.kind]} />
                  <div class="ap-note__body">
                    <p class="ap-note__kind">{KIND_LABEL[n.kind]}{n.read ? '' : <span class="ap-chip">new</span>}</p>
                    <p class="ap-note__title"><Link to={n.to}>{n.title}</Link></p>
                    <p class="ap-note__text">{n.body}</p>
                  </div>
                  <time class="ap-note__at" dateTime={n.at}>{when(n.at)}</time>
                </li>
              ))}
            </ul>
          )}
      </Section>
      <Section label="Settings">
        <NotificationSettings />
      </Section>
    </div>
  )
}
