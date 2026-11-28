// Pieces the knowledge views share: a state as glyph AND word, the level tabs, Markdown read as text
// (no HTML is ever built from a page), a confirm dialog for anything that leaves this machine or runs
// something on it, and the bridge button.

import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { levelName } from '../../api/normalize'
import { Glyph, type GlyphName } from '../../design/Glyph'
import { href } from '../../router'
import { sendToClaude } from '../../shell/bridge'
import { Dialog } from '../../shell/Dialog'
import { Kbd, Link } from '../../shell/Link'
import { api } from '../../store/data'
import { blocks, type Inline } from './model'
import './knowledge.css'

export type Tone = 'ok' | 'warn' | 'fail' | 'info' | 'run'

const TONE_GLYPH: Record<Tone, GlyphName> = { ok: 'visited', warn: 'warn', fail: 'warn', info: 'none', run: 'current' }

/** A state: always its glyph and its word. */
export function State({ tone, word, title }: { tone: Tone; word: string; title?: string }) {
  return (
    <span class={`kn-state is-${tone}`} title={title}>
      <Glyph name={TONE_GLYPH[tone]} />
      <span>{word}</span>
    </span>
  )
}

/** The levels the person may open here: project, flowie (never on a shared screen), each hive. */
export function useLevels(): string[] {
  const ctx = api.context().data.value
  const out: string[] = []
  if (ctx?.project) out.push('project')
  if (ctx?.flowie && !ctx.screen) out.push('flowie')
  for (const h of ctx?.hives ?? []) out.push(`hive:${h.key}`)
  return out
}

export function LevelTabs({ path, level, levels, label }: { path: string; level: string; levels: string[]; label: string }) {
  const ctx = api.context().data.value
  return (
    <nav class="ap-tabs" aria-label={label}>
      {levels.map((l, i) => (
        <Link key={l} to={href(path, { level: l })} class={`ap-tab${l === level ? ' is-current' : ''}`} aria-current={l === level ? 'page' : undefined} peek={false}>
          {levelName(l, ctx?.hives)} <Kbd keys={String(i + 1)} />
        </Link>
      ))}
    </nav>
  )
}

function Inlines({ parts, onLink }: { parts: Inline[]; onLink?: (target: string) => void }) {
  return (
    <>
      {parts.map((p, i) => {
        if (p.kind === 'code') return <code key={i}>{p.text}</code>
        if (p.kind === 'strong') return <strong key={i}>{p.text}</strong>
        if (p.kind === 'em') return <em key={i}>{p.text}</em>
        if (p.kind === 'link') {
          return onLink
            ? <button key={i} type="button" class="kn-wikilink" onClick={() => onLink(p.target!)}>{p.text}</button>
            : <span key={i} class="kn-wikilink">{p.text}</span>
        }
        return <span key={i}>{p.text}</span>
      })}
    </>
  )
}

/** A Markdown page as Preact elements: headings, paragraphs, lists, quotes, code. Text stays text. */
export function Markdown({ body, onLink }: { body: string; onLink?: (target: string) => void }) {
  return (
    <div class="kn-md">
      {blocks(body).map((b, i) => {
        switch (b.kind) {
          case 'heading': {
            const H = (`h${Math.min(b.level + 2, 6)}`) as 'h3'
            return <H key={i}><Inlines parts={b.inline} onLink={onLink} /></H>
          }
          case 'para': return <p key={i}><Inlines parts={b.inline} onLink={onLink} /></p>
          case 'quote': return <blockquote key={i}><Inlines parts={b.inline} onLink={onLink} /></blockquote>
          case 'code': return <pre key={i}><code>{b.text}</code></pre>
          case 'rule': return <hr key={i} />
          case 'list': {
            const L = b.ordered ? 'ol' : 'ul'
            return <L key={i}>{b.items.map((it, j) => <li key={j}><Inlines parts={it} onLink={onLink} /></li>)}</L>
          }
        }
      })}
    </div>
  )
}

/** Asks before something runs or leaves the machine; the button is the person's explicit yes. */
export function Confirm({ open, title, children, yes, onYes, onClose }: {
  open: boolean
  title: string
  children: ComponentChildren
  yes: string
  onYes: () => void
  onClose: () => void
}) {
  return (
    <Dialog open={open} onClose={onClose} label={title} class="kn-confirm" focus=".kn-confirm__no">
      <div class="kn-confirm__body">
        <h2 class="ap-h2">{title}</h2>
        {children}
      </div>
      <div class="kn-confirm__foot">
        <button type="button" class="ap-btn is-quiet kn-confirm__no" onClick={onClose}>Not now</button>
        <button type="button" class="ap-btn" onClick={() => { onYes(); onClose() }}>{yes}</button>
      </div>
    </Dialog>
  )
}

/** Sends a command to the live Claude Code session (the person starts it there). Hidden on a shared screen. */
export function Ask({ command, label, quiet = true }: { command: string; label?: string; quiet?: boolean }) {
  const ctx = api.context().data.value
  if (ctx?.screen) return null
  return (
    <button type="button" class={`ap-btn is-small${quiet ? ' is-quiet' : ''}`} onClick={() => void sendToClaude(command)} title={`Sends ${command} to Claude Code`}>
      {label ?? <>Run <span class="ap-mono">{command}</span></>}
    </button>
  )
}

/** A button that needs a second press: for actions with an effect but no data leaving the machine. */
export function PressAgain({ label, again, run }: { label: string; again: string; run: () => void }) {
  const [armed, setArmed] = useState(false)
  return (
    <button type="button" class="ap-btn is-small is-quiet" onBlur={() => setArmed(false)}
      onClick={() => { if (!armed) return setArmed(true); setArmed(false); run() }}>
      {armed ? again : label}
    </button>
  )
}

export function Empty({ children }: { children: ComponentChildren }) {
  return <div class="ap-empty"><p>{children}</p></div>
}
