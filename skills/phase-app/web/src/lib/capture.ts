// Quick capture: one line becomes a task. `tomorrow 14:00 check ICA #eeg @jana` →
// { title: 'check ICA', due: tomorrow, time: '14:00', tags: ['eeg'], owner: 'jana' }.
//
// Date words come from the browser's Intl data for the person's languages (plus English), never from
// a hand-written word list: "today", "tomorrow", "in 3 days", weekday names, in any language Intl
// knows. Language-neutral forms always work: 2026-12-01, +3d, +2w, 14:00. `^flowie`, `^project` or
// `^hive` (or `^hive:key`) picks the board; an alias at the start expands (Settings → Aliases).

import { addDays, daysBetween } from './dates'

export interface Captured {
  title: string
  due: string | null
  time: string | null
  tags: string[]
  owner: string | null
  level: string | null
}

const fold = (s: string) => s.toLocaleLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[.,]$/, '')

/** Phrase → days from today, built from Intl for each locale. */
export function dayPhrases(locales: readonly string[], today: string): Map<string, number> {
  const phrases = new Map<string, number>()
  const todayDow = new Date(`${today}T12:00:00Z`).getUTCDay()
  for (const locale of locales) {
    let rtf: Intl.RelativeTimeFormat
    let long: Intl.DateTimeFormat
    let short: Intl.DateTimeFormat
    try {
      rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
      long = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' })
      short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
    } catch {
      continue
    }
    for (let n = 0; n <= 21; n++) {
      const phrase = fold(rtf.format(n, 'day'))
      if (!phrases.has(phrase)) phrases.set(phrase, n)
    }
    for (let w = 1; w <= 8; w++) {
      const phrase = fold(rtf.format(w, 'week'))
      if (!phrases.has(phrase)) phrases.set(phrase, w * 7)
    }
    // 1970-01-04 was a Sunday: getUTCDay 0
    for (let dow = 0; dow < 7; dow++) {
      const date = new Date(Date.UTC(1970, 0, 4 + dow))
      const ahead = ((dow - todayDow + 7) % 7) || 7
      for (const name of [long.format(date), short.format(date)]) {
        const phrase = fold(name)
        if (phrase && !phrases.has(phrase)) phrases.set(phrase, ahead)
      }
    }
  }
  return phrases
}

export function parseCapture(
  input: string,
  options: { today: string; locales?: readonly string[]; aliases?: Record<string, string> },
): Captured {
  const locales = [...(options.locales ?? []), 'en']
  const phrases = dayPhrases(locales, options.today)
  let words = input.trim().split(/\s+/).filter(Boolean)
  const alias = words[0] ? options.aliases?.[words[0].toLowerCase()] : undefined
  if (alias) words = [...alias.split(/\s+/), ...words.slice(1)]

  const out: Captured = { title: '', due: null, time: null, tags: [], owner: null, level: null }
  const rest: string[] = []
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    if (/^#[\p{L}\p{N}_-]+$/u.test(word)) {
      out.tags.push(word.slice(1))
      continue
    }
    if (/^@[\p{L}\p{N}_.-]+$/u.test(word) && !out.owner) {
      out.owner = word.slice(1)
      continue
    }
    if (/^\^(project|flowie|hive(:[\w.-]+)?)$/.test(word)) {
      out.level = word.slice(1)
      continue
    }
    if (!out.time && /^([01]?\d|2[0-3]):[0-5]\d$/.test(word)) {
      out.time = word.padStart(5, '0')
      continue
    }
    if (!out.due && /^\d{4}-\d{2}-\d{2}$/.test(word) && !Number.isNaN(Date.parse(word))) {
      out.due = word
      continue
    }
    const plus = /^\+(\d{1,3})([dw])$/.exec(word)
    if (!out.due && plus) {
      out.due = addDays(options.today, Number(plus[1]) * (plus[2] === 'w' ? 7 : 1))
      continue
    }
    if (!out.due) {
      let matched = 0
      for (let len = Math.min(4, words.length - i); len >= 1; len--) {
        const phrase = fold(words.slice(i, i + len).join(' '))
        const days = phrases.get(phrase)
        if (days !== undefined) {
          out.due = addDays(options.today, days)
          matched = len
          break
        }
      }
      if (matched) {
        i += matched - 1
        continue
      }
    }
    rest.push(word)
  }
  out.title = rest.join(' ')
  return out
}

/** The parsed line as people read it under the field: "due tomorrow 14:00 · #eeg · @jana". */
export function describeCapture(c: Captured, today: string, locale = 'en'): string[] {
  const parts: string[] = []
  if (c.due) {
    const days = daysBetween(today, c.due)
    const day = Math.abs(days) <= 14 ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day') : c.due
    parts.push(`due ${day}${c.time ? ` ${c.time}` : ''}`)
  } else if (c.time) {
    parts.push(`at ${c.time}`)
  }
  for (const tag of c.tags) parts.push(`#${tag}`)
  if (c.owner) parts.push(`@${c.owner}`)
  if (c.level) parts.push(`on ${c.level}`)
  return parts
}
