// The paper (the living skeleton, its reporting gaps, the X-ray, who wrote what, citation cards from
// the DOI cache) and release readiness (each check with its test and date, the DOI register, and the
// opt-in items, all off until the person switches them on).

import { useState } from 'preact/hooks'
import { sendToClaude } from '../../shell/bridge'
import { api } from '../../store/data'
import { Loading, PageHead, Section } from '../parts'
import { kapi, write, type Citation, type OptIn } from './data'
import { Ask, Confirm, Empty, State, type Tone } from './parts'

const CITE: Record<Citation['status'], { tone: Tone; word: string }> = {
  ok: { tone: 'ok', word: 'resolves' },
  note: { tone: 'info', word: 'resolves, with a note' },
  flag: { tone: 'fail', word: 'flagged' },
  unchecked: { tone: 'warn', word: 'not checked' },
}

const SEVERITY_TONE: Record<string, Tone> = { red: 'fail', orange: 'warn' }

export function Paper(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = kapi.paper()
  return (
    <div class="ap-view kn-paper">
      <PageHead title="Paper" sub="The living paper skeleton, its gaps, the X-ray of the manuscript and its citations" />
      {!ctx?.project ? <Empty>This view reads a project. Open the app from a project folder.</Empty> : (
        <Loading q={q} what="the paper">
          {p => (
            <>
              <Section label="Living paper" aside={<Ask command={p.commands.sync} label="Sync the skeleton in Claude Code" />}>
                {!p.skeleton.exists ? (
                  <p class="ap-quiet">{p.auto ? 'The skeleton has not been built yet.' : 'The living paper is off.'} <span class="ap-mono">/neuroflow:paper --auto on</span> keeps a fact skeleton that grows with the project.</p>
                ) : (
                  <>
                    <p>
                      <State tone={p.skeleton.frozen ? 'info' : 'ok'} word={p.skeleton.frozen ? 'frozen: the paper is submitted or in revision' : `synced ${p.skeleton.synced ?? 'at an unknown date'}`} />
                    </p>
                    <dl class="ap-facts">
                      <div><dt>Facts</dt><dd>{p.ledger.keys} ({p.ledger.final} final)</dd></div>
                      <div><dt>Reporting gaps</dt><dd>{p.gaps.length}</dd></div>
                      <div><dt>Results without a final result</dt><dd>{p.skeleton.open_slots.length ? p.skeleton.open_slots.join(', ') : 'none'}</dd></div>
                    </dl>
                    {p.gaps.length > 0 && (
                      <div class="ap-tablewrap">
                        <table class="ap-table">
                          <thead><tr><th scope="col">Gap</th><th scope="col">Checklist item</th><th scope="col">Fill with</th></tr></thead>
                          <tbody>{p.gaps.map((g, i) => <tr key={i}><th scope="row">{g.gap}</th><td>{g.item}</td><td class="ap-mono">{g.fill}</td></tr>)}</tbody>
                        </table>
                      </div>
                    )}
                    {p.ledger.rows.length > 0 && (
                      <details class="kn-details">
                        <summary>The facts ({p.ledger.rows.length})</summary>
                        <div class="ap-tablewrap">
                          <table class="ap-table">
                            <thead><tr><th scope="col">Key</th><th scope="col">Value</th><th scope="col">Source</th><th scope="col">State</th></tr></thead>
                            <tbody>
                              {p.ledger.rows.map(r => (
                                <tr key={r.key}><th scope="row" class="ap-mono">{r.key}</th><td>{r.value}</td><td class="ap-mono">{r.source}</td>
                                  <td><State tone={r.status === 'final' ? 'ok' : 'info'} word={r.status === 'final' ? 'final (a person declared it)' : 'draft'} /></td></tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                  </>
                )}
              </Section>
              <Section label="Who wrote what">
                <dl class="ap-facts">
                  <div><dt>Decisions by a person</dt><dd>{p.attribution.decisions.person}</dd></div>
                  <div><dt>Drafted by the model, approved</dt><dd>{p.attribution.decisions.model_approved}</dd></div>
                  <div><dt>Drafted by the model, not approved</dt><dd>{p.attribution.decisions.model}</dd></div>
                  <div><dt>Facts declared final by a person</dt><dd>{p.attribution.facts.final_by_person}</dd></div>
                  {p.attribution.xray && <div><dt>X-ray findings</dt><dd>{p.attribution.xray.by_script} from scripts, {p.attribution.xray.by_model} from the model; {p.attribution.xray.accepted} accepted, {p.attribution.xray.rejected} rejected by a person</dd></div>}
                  <div><dt>AI-use statement</dt><dd>{p.attribution.ai_use_statement ? <State tone="ok" word="drafted" /> : <State tone="info" word="not drafted (/paper --submit)" />}</dd></div>
                </dl>
                <p class="ap-quiet kn-small">What the model and the people did, never a ranking of people: authorship and CRediT are written by people.</p>
              </Section>
              {p.xray && (
                <Section label="X-ray" aside={<Ask command={p.commands.xray} label="X-ray a manuscript in Claude Code" />}>
                  {p.xray.files.length === 0 ? <p class="ap-quiet">No X-ray yet.</p> : (
                    <>
                      <p class="ap-quiet kn-small">
                        {p.xray.files[p.xray.files.length - 1]!.file}: {p.xray.files[p.xray.files.length - 1]!.red_open} red, {p.xray.files[p.xray.files.length - 1]!.orange_open} orange open · on this machine only
                      </p>
                      <ul class="kn-findings">
                        {p.xray.findings.slice(0, 40).map(f => (
                          <li key={f.id} class={`is-${f.status ?? 'open'}`}>
                            <State tone={f.status === 'open' ? SEVERITY_TONE[f.severity ?? ''] ?? 'info' : 'ok'} word={`${f.severity ?? ''} · ${f.status ?? 'open'}`} />
                            <span class="ap-mono">{f.id}</span> <span>{f.finding}</span>
                            {f.fix && <span class="ap-quiet"> Fix: {f.fix}</span>}
                            {f.reason && <span class="ap-quiet"> Rejected: {f.reason}</span>}
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </Section>
              )}
              <Section label="Citations">
                {p.citations.length === 0 ? <p class="ap-quiet">No DOI has been checked yet (.neuroflow/paper/doi-cache.json).</p> : (
                  <ul class="kn-cites">
                    {p.citations.map(c => (
                      <li key={c.doi} class={`kn-cite is-${c.status}`}>
                        <State tone={CITE[c.status].tone} word={CITE[c.status].word} />
                        <p class="kn-cite__title">{c.title ?? c.doi}</p>
                        <p class="ap-quiet kn-small">{[c.container, c.year].filter(Boolean).join(', ')}</p>
                        <p class="ap-mono kn-small">{c.doi}</p>
                        <p class="kn-small">{c.label}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
            </>
          )}
        </Loading>
      )}
    </div>
  )
}

export function Release(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = kapi.release()
  return (
    <div class="ap-view kn-release">
      <PageHead title="Release" sub="What a submission or a data release needs, each check with its test and date. No overall score." />
      {!ctx?.project ? <Empty>This view reads a project. Open the app from a project folder.</Empty> : (
        <Loading q={q} what="the release checks">
          {r => (
            <>
              <Section label="Checks">
                <ul class="kn-checks">
                  {r.checks.map(c => (
                    <li key={c.id} data-check={c.id}>
                      <State tone={c.state} word={{ ok: 'done', warn: 'look at it', fail: 'not ready', info: 'not applicable yet' }[c.state]} />
                      <span class="kn-checks__label">{c.label}</span>
                      <span class="kn-checks__detail">{c.detail}</span>
                      {c.fix && <Ask command={c.fix} label={c.fix} />}
                    </li>
                  ))}
                </ul>
              </Section>
              <Section label="DOI register">
                {r.dois.length === 0 ? <p class="ap-quiet">No DOI recorded yet. /neuroflow:output --archive records the dataset and code DOIs.</p> : (
                  <ul class="kn-dois">
                    {r.dois.map(d => (
                      <li key={`${d.kind}${d.doi}`}>
                        <span class="ap-label">{d.kind}</span>
                        <span class="ap-mono kn-dois__doi">{d.doi}</span>
                        <span class="ap-quiet kn-small">recorded in <span class="ap-mono">{d.where}</span></span>
                        <span class="kn-small">{d.check}{d.checked_at ? ` (${d.checked_at})` : ''}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>
              <OptInSection />
            </>
          )}
        </Loading>
      )}
    </div>
  )
}

function OptInSection() {
  const q = kapi.optins()
  const [ask, setAsk] = useState<{ item: OptIn; kind: 'on' | 'run' } | null>(null)
  const toggle = async (item: OptIn, on: boolean, confirm = false) => {
    const out = await write('/api/knowledge/optins', { id: item.id, on, confirm }, `${item.label} ${on ? 'on' : 'off'}`)
    if (out) q.invalidate()
  }
  const run = async (item: OptIn) => {
    if (item.run === 'bridge' && item.command) void sendToClaude(item.command)
    else if (await write('/api/knowledge/citations/check', { confirm: true }, 'Checking the cited DOIs: the paper view updates when it is done')) kapi.paper().invalidate()
  }
  return (
    <Section label="Opt-in items">
      <Loading q={q} what="the opt-ins">
        {o => (
          <>
            <p class="ap-quiet kn-small">{o.note}.</p>
            {o.screen && <p class="ap-quiet">Shown as off on a shared screen.</p>}
            <ul class="kn-optins">
              {o.items.map(item => (
                <li key={item.id} data-optin={item.id}>
                  <div class="kn-optins__head">
                    <State tone={item.on ? 'ok' : 'info'} word={item.on ? 'on' : 'off'} />
                    <span class="kn-optins__label">{item.label}</span>
                    <span class="ap-quiet kn-small">{item.network ? `contacts ${item.network}` : 'stays on this machine'}</span>
                  </div>
                  <p class="kn-small">{item.what}</p>
                  {!o.screen && (
                    <div class="kn-actions">
                      {item.on
                        ? <button type="button" class="ap-btn is-small is-quiet" onClick={() => void toggle(item, false)}>Switch off</button>
                        : <button type="button" class="ap-btn is-small is-quiet" onClick={() => (item.network ? setAsk({ item, kind: 'on' }) : void toggle(item, true))}>Switch on</button>}
                      {item.on && <button type="button" class="ap-btn is-small" onClick={() => (item.network ? setAsk({ item, kind: 'run' }) : void run(item))}>
                        {item.run === 'bridge' ? 'Ask Claude Code to do it' : 'Check now'}
                      </button>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </Loading>
      <Confirm open={ask !== null} onClose={() => setAsk(null)}
        title={ask ? (ask.kind === 'on' ? `Switch on ${ask.item.label}?` : `${ask.item.label}: contact ${ask.item.network} now?`) : ''}
        yes={ask?.kind === 'on' ? 'Switch it on' : 'Yes, go ahead'}
        onYes={() => { if (ask) void (ask.kind === 'on' ? toggle(ask.item, true, true) : run(ask.item)) }}>
        {ask && (
          <>
            <p>{ask.item.what}</p>
            <p><State tone="warn" word={`This reaches ${ask.item.network}.`} /> {ask.kind === 'on' ? 'Switching it on runs nothing yet: every run asks you again.' : ask.item.run === 'bridge' ? 'Claude Code asks once more before anything leaves.' : 'Only the DOI strings leave this machine.'}</p>
          </>
        )}
      </Confirm>
    </Section>
  )
}
