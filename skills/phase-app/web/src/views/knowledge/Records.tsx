// The project's records: decisions (every phase's reasoning log, with who wrote each line), figures
// with their provenance, integrity (ethics, the frozen preregistration's hashes, raw data) and finance
// (read on this machine only). Each check names its test and its date; nothing is rolled into a score.

import { useState } from 'preact/hooks'
import { api } from '../../store/data'
import { when } from '../../lib/dates'
import { Loading, PageHead, Section } from '../parts'
import { kapi, type Entry, type Total } from './data'
import { filterEntries, WHO_WORD } from './model'
import { Ask, Empty, State, type Tone } from './parts'
import { askAttr } from '../ai/ask-object'

const WHO_TONE: Record<Entry['who'], Tone> = { person: 'ok', 'model-approved': 'info', model: 'warn' }

function NoProject() {
  return <Empty>This view reads a project. Open the app from a project folder.</Empty>
}

// ── decisions ─────────────────────────────────────────────────────────────────────────────────
export function Decisions(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<string | null>(null)
  const [who, setWho] = useState<Entry['who'] | null>(null)
  const q = kapi.decisions()
  return (
    <div class="ap-view kn-decisions">
      <PageHead title="Decisions" sub="Every phase's reasoning log: what was decided, why, and who wrote it" />
      {!ctx?.project ? <NoProject /> : (
        <Loading q={q} what="the decisions">
          {d => {
            const shown = filterEntries(d.entries, text, phase, who)
            return (
              <>
                <dl class="ap-facts kn-attr" aria-label="Who wrote the decisions">
                  <div><dt>By a person</dt><dd>{d.attribution.person}</dd></div>
                  <div><dt>Drafted by the model, approved</dt><dd>{d.attribution.model_approved}</dd></div>
                  <div><dt>Drafted by the model, not approved</dt><dd>{d.attribution.model}</dd></div>
                </dl>
                <div class="ap-toolbar" role="group" aria-label="Filters">
                  <label class="ap-field">
                    <span class="ap-label">Filter</span>
                    <input type="search" value={text} placeholder="statement, reason or source" onInput={e => setText((e.currentTarget as HTMLInputElement).value)} />
                  </label>
                  <label class="ap-field">
                    <span class="ap-label">Phase</span>
                    <select value={phase ?? ''} onChange={e => setPhase((e.currentTarget as HTMLSelectElement).value || null)}>
                      <option value="">every phase</option>
                      {d.phases.map(p => <option key={p.id} value={p.id}>{p.id} ({p.count})</option>)}
                    </select>
                  </label>
                  <label class="ap-field">
                    <span class="ap-label">Written</span>
                    <select value={who ?? ''} onChange={e => setWho(((e.currentTarget as HTMLSelectElement).value || null) as Entry['who'] | null)}>
                      <option value="">by anyone</option>
                      {(Object.keys(WHO_WORD) as Entry['who'][]).map(w => <option key={w} value={w}>{WHO_WORD[w]}</option>)}
                    </select>
                  </label>
                </div>
                <p class="ap-quiet kn-small" aria-live="polite">{shown.length} of {d.total} decisions</p>
                {shown.length === 0 ? <p class="ap-quiet">No decision matches.</p> : (
                  <ul class="ap-decisions">
                    {shown.slice(0, 300).map((e, i) => (
                      <li key={i} tabIndex={0} data-ask={askAttr({ kind: 'decision', id: e.at ? `${e.phase}@${e.at}` : `${e.phase}#${i}`, title: e.statement, level: 'project' })}>
                        <p class="ap-decisions__statement">{e.statement}</p>
                        {e.reasoning && <p class="ap-decisions__why">{e.reasoning}</p>}
                        <p class="ap-decisions__meta">
                          {e.at && <span>{when(e.at)}</span>}<span>{e.phase}</span>{e.source && <span>{e.source}</span>}
                          <State tone={WHO_TONE[e.who]} word={WHO_WORD[e.who]} />
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          }}
        </Loading>
      )}
    </div>
  )
}

// ── figures ───────────────────────────────────────────────────────────────────────────────────
const FIG_TONE = { match: 'ok', changed: 'warn', missing: 'fail', 'not-hashed': 'info' } as const
const FIG_WORD = { match: 'matches its run', changed: 'changed since its run', missing: 'missing', 'not-hashed': 'not hashed in the record' } as const

export function Figures(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = kapi.figures()
  return (
    <div class="ap-view kn-figures">
      <PageHead title="Figures" sub="Each figure against the run record that made it (nf_provenance.py)">
        <Ask command="/neuroflow:data-analyze" label="Regenerate in Claude Code" />
      </PageHead>
      {!ctx?.project ? <NoProject /> : (
        <Loading q={q} what="the figures">
          {f => (f.figures.length === 0 ? (
            <Empty>No figure has a run record yet. Pipelines that call nf_provenance.py record what they wrote; /neuroflow:data-analyze sets it up.</Empty>
          ) : (
            <>
              <p class="ap-quiet kn-small">{f.test}, {f.checked} · {f.records} run {f.records === 1 ? 'record' : 'records'}</p>
              <div class="ap-tablewrap">
                <table class="ap-table">
                  <thead><tr><th scope="col">Figure</th><th scope="col">State</th><th scope="col">Made by</th><th scope="col">Run</th><th scope="col">Figure check</th></tr></thead>
                  <tbody>
                    {f.figures.map(fig => (
                      <tr key={fig.path} data-figure={fig.path} tabIndex={0} data-ask={askAttr({ kind: 'figure', id: fig.path, title: fig.path.split('/').pop() ?? fig.path, level: 'project' })}>
                        <th scope="row" class="ap-mono">{fig.path}</th>
                        <td><State tone={FIG_TONE[fig.state]} word={FIG_WORD[fig.state]} /></td>
                        <td class="ap-mono">{fig.script ?? '–'}</td>
                        <td>{fig.finished_at ? when(fig.finished_at) : '–'}{fig.commit ? <> · <span class="ap-mono">{fig.commit}</span>{fig.dirty ? ' (uncommitted changes)' : ''}</> : null}</td>
                        <td>{fig.notes.length ? fig.notes.map((n, i) => <span key={i} class="kn-note">{n.finding} ({n.status})</span>) : <span class="ap-quiet">none</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ))}
        </Loading>
      )}
    </div>
  )
}

// ── integrity ─────────────────────────────────────────────────────────────────────────────────
function ethicsTone(effective: string | null, days: number | null | undefined): Tone {
  if (effective === 'approved') return days !== null && days !== undefined && days < 30 ? 'warn' : 'ok'
  if (effective === 'not-applicable') return 'ok'
  if (effective === 'unconfirmed' || effective === 'pending') return 'warn'
  return effective ? 'fail' : 'info'
}

export function Integrity(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = kapi.integrity()
  return (
    <div class="ap-view kn-integrity">
      <PageHead title="Integrity" sub="Ethics approval, the frozen preregistration and raw data, as their files record them">
        <Ask command="/neuroflow:sentinel" label="Audit with /neuroflow:sentinel" />
      </PageHead>
      {!ctx?.project ? <NoProject /> : (
        <Loading q={q} what="the integrity state">
          {i => {
            const e = i.ethics
            const p = i.preregistration
            return (
              <>
                <Section label="Ethics" aside={<Ask command={i.commands['ethics'] ?? '/neuroflow:ethics'} />}>
                  <p><State tone={ethicsTone(e.effective, e.days_left)} word={
                    e.effective === 'unconfirmed' ? `${e.status}, but not set by a person: counts as not approved`
                      : e.effective === 'not-applicable' ? 'not applicable (no participant data)'
                        : e.effective ?? 'no ethics status recorded'} /></p>
                  <dl class="ap-facts">
                    <div><dt>Approval</dt><dd class="ap-mono">{e.approval_id ?? '–'}</dd></div>
                    <div><dt>Expires</dt><dd>{e.expires ? `${e.expires}${e.days_left !== null && e.days_left !== undefined ? ` (${e.days_left} days)` : ''}` : '–'}</dd></div>
                    <div><dt>The model may read</dt><dd>{e.ai_effective === 'none' ? 'no participant data' : e.ai_effective === 'pseudonymised' ? 'pseudonymised data only' : e.ai_effective === 'identifiable' ? 'data as approved' : 'not applicable'}</dd></div>
                    <div><dt>Set by</dt><dd>{e.set_by ?? '–'}{e.set_at ? `, ${when(e.set_at)}` : ''}</dd></div>
                  </dl>
                </Section>
                <Section label="Preregistration" aside={<Ask command={i.commands['preregistration'] ?? '/neuroflow:preregistration'} />}>
                  <p>
                    {p.status === 'frozen'
                      ? <State tone={p.verify.findings.length ? 'fail' : 'ok'} word={p.verify.findings.length ? `frozen ${p.frozen_at?.slice(0, 10) ?? ''}: ${p.verify.findings.length} ${p.verify.findings.length === 1 ? 'finding' : 'findings'}` : `frozen ${p.frozen_at?.slice(0, 10) ?? ''}, every file matches`} />
                      : <State tone="info" word={p.status ? `${p.status}: not frozen` : 'no preregistration'} />}
                  </p>
                  {p.status === 'frozen' && (
                    <>
                      <p class="ap-quiet kn-small">{p.verify.test}, {p.verify.checked}{p.registry ? ` · ${p.registry}` : ''}{p.doi ? ` · ${p.doi}` : ''}</p>
                      <ul class="kn-list">
                        {p.verify.files.map(f => (
                          <li key={f.path}><State tone={f.ok ? 'ok' : 'fail'} word={f.ok ? 'matches' : 'changed'} /> <span class="ap-mono">{f.path}</span> <span class="ap-quiet ap-mono">{f.expected}…</span></li>
                        ))}
                      </ul>
                      {p.verify.findings.map((f, n) => <p key={n} class="ap-error">{f.kind}: {f.path} — {f.detail}</p>)}
                    </>
                  )}
                  {p.verify.error && <p class="ap-error">{p.verify.error}</p>}
                  <h3 class="ap-label kn-sub">Deviations ({p.deviations.length})</h3>
                  {p.deviations.length ? <ul class="kn-list">{p.deviations.map((d, n) => <li key={n}>{d}</li>)}</ul> : <p class="ap-quiet">None recorded.</p>}
                </Section>
                <Section label="Raw data">
                  {i.raw_data.folders.length ? (
                    <ul class="kn-list">
                      {i.raw_data.folders.map(f => (
                        <li key={f.path}><State tone={f.exists ? 'ok' : 'warn'} word={f.exists ? 'present' : 'declared, not found'} /> <span class="ap-mono">{f.path}</span>{f.declared ? <span class="ap-quiet"> (raw_roots)</span> : <span class="ap-quiet"> (not in raw_roots)</span>}</li>
                      ))}
                    </ul>
                  ) : <p class="ap-quiet">No raw-data folder here.</p>}
                  <p class="ap-quiet kn-small">{i.raw_data.rule}.</p>
                </Section>
              </>
            )
          }}
        </Loading>
      )}
    </div>
  )
}

// ── finance ───────────────────────────────────────────────────────────────────────────────────
function Totals({ rows, keys }: { rows: Total[]; keys: (keyof Total)[] }) {
  return (
    <div class="ap-tablewrap">
      <table class="ap-table">
        <thead><tr>{keys.map(k => <th key={k} scope="col">{String(k).replace('_', ' ')}</th>)}<th scope="col">Total</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{keys.map(k => <td key={k} class="ap-mono">{r[k]}</td>)}<td class="ap-num">{r.total} {r.currency}</td></tr>)}</tbody>
      </table>
    </div>
  )
}

export function Finance(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = kapi.finance()
  return (
    <div class="ap-view kn-finance">
      <PageHead title="Finance" sub="Grant spending from the expense logs, totals by ledger.py">
        <Ask command="/neuroflow:finance" label="Log an expense in Claude Code" />
      </PageHead>
      <p class="kn-banner"><State tone="info" word="On this machine only: the app never caches, syncs, exports or shows finance on a shared screen." /></p>
      {ctx?.screen ? <Empty>Finance is not shown on a shared screen.</Empty> : !ctx?.project ? <NoProject /> : (
        <Loading q={q} what="the finance">
          {f => (!f.totals ? <Empty>No expense log yet (.neuroflow/finance/expenses-*.md). /neuroflow:finance starts one.</Empty> : (
            <>
              <p class="ap-quiet kn-small">{f.rows} expenses in {f.files.join(', ')} · {f.test}</p>
              <Section label="By grant"><Totals rows={f.totals.by_grant} keys={['grant', 'currency']} /></Section>
              <Section label="By budget line"><Totals rows={f.totals.by_grant_budget_line} keys={['grant', 'budget_line', 'currency']} /></Section>
              <Section label="By category"><Totals rows={f.totals.by_grant_category} keys={['grant', 'category', 'currency']} /></Section>
              {f.budget && (
                <Section label={`Against the budget (${f.budget_file ?? ''})`}>
                  <div class="ap-tablewrap">
                    <table class="ap-table">
                      <thead><tr><th scope="col">Grant</th><th scope="col">Budget line</th><th scope="col">Budget</th><th scope="col">Spent</th><th scope="col">Remaining</th><th scope="col">State</th></tr></thead>
                      <tbody>
                        {f.budget.map((b, i) => (
                          <tr key={i}>
                            <td class="ap-mono">{b.grant}</td><td class="ap-mono">{b.budget_line || '–'}</td>
                            <td class="ap-num">{b.budget ?? '–'} {b.currency}</td><td class="ap-num">{b.spent} {b.currency}</td>
                            <td class="ap-num">{b.remaining ?? '–'}</td>
                            <td><State tone={b.overspent ? 'fail' : b.budget === null ? 'warn' : 'ok'} word={b.overspent ? 'overspent' : b.budget === null ? 'not in the budget' : 'within'} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Section>
              )}
              <Section label="Findings">
                {f.findings.length ? <ul class="kn-list">{f.findings.map((x, i) => <li key={i}><State tone="warn" word={x.message} /> <span class="ap-quiet">{x.file}{x.line ? `:${x.line}` : ''}</span></li>)}</ul>
                  : <p class="ap-quiet"><State tone="ok" word="ledger.py found nothing: no malformed row, no overspent line" /></p>}
              </Section>
            </>
          ))}
        </Loading>
      )}
    </div>
  )
}
