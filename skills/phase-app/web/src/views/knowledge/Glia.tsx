// glia: first the person's glias (always-on agents, each with its own repository: alive or last seen, what each does,
// its inbox and results, Send a task); then this project's rules as before — the 24-hour dial of runs and schedule
// slots, the rules with their state on this machine, every
// limit (any metric, period and scope) with what it used, the usage of the last day, and the person's
// controls — pause, resume, approve and the kill switch — each through glia.py.

import { useEffect, useState } from 'preact/hooks'
import { when } from '../../lib/dates'
import { api } from '../../store/data'
import { Loading, PageHead, Section } from '../parts'
import { kapi, write, type GliaFull, type GliaRule } from './data'
import { limitLine, runState } from './model'
import { Ask, Confirm, Empty, PressAgain, State, type Tone } from './parts'
import { GliaDial } from './rings'
import { askAttr } from '../ai/ask-object'
import { GliasSection } from '../Glias'

const RULE_TONE: Record<string, Tone> = {
  active: 'ok', 'limit-wait': 'warn', paused: 'warn', disabled: 'info', 'other-host': 'info',
  unapproved: 'warn', changed: 'warn', refused: 'fail', invalid: 'fail',
}
const RUN_TONE = { done: 'ok', failed: 'fail', running: 'run', other: 'info' } as const

async function act(body: Record<string, unknown>, done: string): Promise<void> {
  const out = await write('/api/glia/action', body, done)
  if (out) {
    kapi.glia().invalidate()
    kapi.gliaDay().invalidate()
    if (typeof body['rule'] === 'string') kapi.gliaRule(body['rule']).invalidate()
  }
}

export function Glia(_: { peek?: boolean }) {
  const ctx = api.context().data.value
  const q = kapi.glia()
  return (
    <div class="ap-view kn-glia">
      <PageHead title="glia" sub="Always-on agents you deploy on your machines, each with its own repository; then this project's rules, on new data or on a schedule">
        <Ask command="/neuroflow:glia" label="Open /neuroflow:glia in Claude Code" />
      </PageHead>
      {ctx && !ctx.screen && <GliasSection label="Your glias" results={5} />}
      <h2 class="ap-label kn-glia__rules">Rules in this project</h2>
      {!ctx?.project ? <Empty>glia's rules run in a project. Open the app from a project folder to see its rules.</Empty> : (
        <Loading q={q} what="glia">
          {g => (g.set_up === false ? (
            <div class="ap-empty">
              <p>glia has no rules in this project yet. A glia is an always-on agent you deploy on a machine: it works the tasks you send it, and this project's rules when new data settles or on a schedule.</p>
              <Ask command="/neuroflow:glia --add" label="Set up a first rule in Claude Code" quiet={false} />
            </div>
          ) : <GliaBody g={g} screen={!!ctx.screen} />)}
        </Loading>
      )}
    </div>
  )
}

function GliaBody({ g, screen }: { g: GliaFull; screen: boolean }) {
  const day = kapi.gliaDay()
  const [approve, setApprove] = useState<string | null>(null)
  const service = g.service
  const state: { tone: Tone; word: string } =
    g.stopped ? { tone: 'fail', word: 'stopped by the kill switch' }
      : g.machine_on === false ? { tone: 'info', word: 'off on this machine' }
        : g.machine_paused ? { tone: 'warn', word: 'paused on this machine' }
          : g.project_paused ? { tone: 'warn', word: 'paused in this project' }
            : g.running ? { tone: 'run', word: `running ${g.running.rule} on ${g.running.unit}` }
              : service && !service.running ? { tone: 'warn', word: service.installed ? 'service installed, not running' : 'service not installed' }
                : { tone: 'ok', word: 'ready' }
  return (
    <>
      <div class="kn-glia__top">
        <Loading q={day} what="the last 24 hours">
          {d => (
            <figure class="kn-glia__dial">
              <GliaDial day={d} />
              <figcaption class="ap-legend">
                <State tone="ok" word="run done" /> <State tone="fail" word="failed" /> <span class="kn-state is-info"><span class="kn-slot" aria-hidden="true" /> scheduled</span> · now at the top, the past day counter-clockwise
              </figcaption>
            </figure>
          )}
        </Loading>
        <div class="kn-glia__facts">
          <p class="kn-glia__state"><State tone={state.tone} word={state.word} /></p>
          <dl class="ap-facts">
            <div><dt>Host</dt><dd class="ap-mono">{g.host ?? 'no glia_host label'}</dd></div>
            <div><dt>Service</dt><dd>{service ? `${service.kind ?? 'none'}${service.heartbeat ? `, heartbeat ${when(service.heartbeat)}` : ''}` : '–'}</dd></div>
            <div><dt>Queue</dt><dd>{g.queued ?? 0} ready, {g.settling ?? 0} settling</dd></div>
            {day.data.value && (
              <div><dt>Last 24 hours</dt><dd>{day.data.value.usage_24h.runs} runs, {day.data.value.usage_24h.failed} failed, {day.data.value.usage_24h.minutes} min, ${day.data.value.usage_24h.usd.toFixed(2)}, {day.data.value.usage_24h.turns} turns</dd></div>
            )}
            {g.since_seen && <div><dt>Since you last looked</dt><dd>{g.since_seen.done} done, {g.since_seen.failed} failed, ${g.since_seen.usd.toFixed(2)}</dd></div>}
          </dl>
          {!screen && (
            <div class="kn-actions">
              {g.stopped || g.machine_paused
                ? <button type="button" class="ap-btn is-small" onClick={() => void act({ action: 'resume', machine: true }, 'glia resumed on this machine')}>Resume on this machine</button>
                : <button type="button" class="ap-btn is-small is-quiet" onClick={() => void act({ action: 'pause', machine: true }, 'glia paused on this machine')}>Pause on this machine</button>}
              {g.project_paused
                ? <button type="button" class="ap-btn is-small" onClick={() => void act({ action: 'resume' }, 'glia resumed in this project')}>Resume this project</button>
                : <button type="button" class="ap-btn is-small is-quiet" onClick={() => void act({ action: 'pause' }, 'glia paused in this project')}>Pause this project</button>}
              {!g.stopped && <PressAgain label="Stop now (kill switch)" again="Press again: end the running job" run={() => void act({ action: 'stop' }, 'glia stopped in this project')} />}
            </div>
          )}
        </div>
      </div>
      {g.attention.length > 0 && (
        <Section label="Needs you">
          <ul class="kn-list">{g.attention.map((a, i) => <li key={i}><State tone="warn" word={a} /></li>)}</ul>
        </Section>
      )}
      <Section label="Rules">
        {g.rules?.length ? (
          <div class="ap-tablewrap">
            <table class="ap-table">
              <thead><tr><th scope="col">Rule</th><th scope="col">Kind</th><th scope="col">State</th><th scope="col">Detail</th>{!screen && <th scope="col">Do</th>}</tr></thead>
              <tbody>
                {g.rules.map(r => (
                  <tr key={r.id} data-rule={r.id} tabIndex={0} data-ask={askAttr({ kind: 'item', id: `glia-rule:${r.id}`, title: `glia rule ${r.id} (${r.state})`, level: 'project' })}>
                    <th scope="row" class="ap-mono">{r.id}</th>
                    <td>{r.kind}</td>
                    <td><State tone={RULE_TONE[r.state] ?? 'info'} word={r.state} /></td>
                    <td class="ap-quiet">{r.detail}</td>
                    {!screen && (
                      <td class="kn-actions">
                        {(r.state === 'unapproved' || r.state === 'changed') && <button type="button" class="ap-btn is-small" onClick={() => setApprove(r.id)}>Review and approve</button>}
                        {r.state === 'paused'
                          ? <button type="button" class="ap-btn is-small is-quiet" onClick={() => void act({ action: 'resume', rule: r.id }, `${r.id} resumed`)}>Resume</button>
                          : r.state === 'active' || r.state === 'limit-wait'
                            ? <button type="button" class="ap-btn is-small is-quiet" onClick={() => void act({ action: 'pause', rule: r.id }, `${r.id} paused`)}>Pause</button> : null}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p class="ap-quiet">No rules yet.</p>}
        {(g.rule_errors ?? []).map((e, i) => <p key={i} class="ap-error">rules.json: {e}</p>)}
      </Section>
      <Section label="Limits">
        {g.limits?.length ? (
          <ul class="kn-list">
            {g.limits.map((l, i) => (
              <li key={i}><State tone={l.hit ? 'warn' : 'ok'} word={l.hit ? 'reached' : 'within'} /> <span class="ap-mono">{limitLine(l)}</span> <span class="ap-quiet">from {l.source}</span></li>
            ))}
          </ul>
        ) : <p class="ap-quiet">No limits set. Add them in user.yaml (glia_limits), rules.json or on a rule: <span class="ap-mono">/neuroflow:glia --budget</span>.</p>}
      </Section>
      <Section label="Recent runs">
        {day.data.value?.runs.length ? (
          <div class="ap-tablewrap">
            <table class="ap-table">
              <thead><tr><th scope="col">When</th><th scope="col">Rule</th><th scope="col">Unit</th><th scope="col">State</th><th scope="col">Minutes</th><th scope="col">USD</th></tr></thead>
              <tbody>
                {[...day.data.value.runs].reverse().map((r, i) => (
                  <tr key={i} tabIndex={0} data-ask={askAttr({ kind: 'run', id: `${r.rule}@${r.at}`, title: `${r.rule} on ${r.unit}: ${r.status}`, level: 'project' })}>
                    <td>{when(r.at)}</td><th scope="row" class="ap-mono">{r.rule}</th><td class="ap-mono">{r.unit}</td>
                    <td><State tone={RUN_TONE[runState(r.status)]} word={r.status} title={r.error ?? undefined} /></td>
                    <td class="ap-num">{r.minutes ?? '–'}</td><td class="ap-num">{r.usd !== null && r.usd !== undefined ? r.usd.toFixed(2) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p class="ap-quiet">No runs in the last 24 hours.</p>}
      </Section>
      {approve && <ApproveDialog id={approve} onClose={() => setApprove(null)} />}
    </>
  )
}

function ApproveDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = kapi.gliaRule(id)
  const rule: GliaRule | undefined = q.data.value
  useEffect(() => void q.load(true), [id])
  return (
    <Confirm open title={`Approve ${id} on this machine?`} yes="Approve this rule here" onClose={onClose}
      onYes={() => void act({ action: 'approve', rule: id, confirm: true }, `${id} approved on this machine`)}>
      <p>This rule will run on this machine whenever its folder or schedule says so, within its limits. glia never commits or pushes. Read it first:</p>
      {rule ? (
        <>
          <pre class="kn-rule"><code>{JSON.stringify(rule.rule, null, 2)}</code></pre>
          <p class="ap-quiet kn-small">sha256 {rule.sha256.slice(0, 16)}… {rule.approved_hash ? '(a different version was approved before)' : '(never approved here)'}</p>
          {rule.errors.map((e, i) => <p key={i} class="ap-error">{e}</p>)}
        </>
      ) : <p class="ap-quiet">{q.error.value ?? 'Reading the rule…'}</p>}
    </Confirm>
  )
}
