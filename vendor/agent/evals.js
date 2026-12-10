// Golden-scenario evals. The same scenario runs two ways:
//   replay: recorded model replies, in `npm test` (fast, free)
//   live:   the real model, inside Forge (a web trigger in the app), to measure the pass rate
// Tools are replaced by the scenario's fixtures in both modes, so evals never touch a real site.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createAgent } from './index.js';
import { isTaken } from '@codegeist/llm';
import { memoryKvs, memoryQueue, drain, scriptedChat } from './testing.js';

/**
 * scenario = {
 *   name, goal, input?,
 *   fixtures: { tool_name: (args) => result },   // stands in for each tool's run()
 *   prechecks?: { tool_name: (args, ctx) => verdict | 'reason' | 'skip' }, // stands in for a write tool's precheck (#49)
 *   decisions?: { tool_name: 'approve' | 'reject' }, // default approve
 *   expect: { status? (default 'done'), grounded? (default true), calls?: ['tool', ...] (successful calls,
 *             in order, others may sit between), notCalled?: [...], cites?: ['X-1'] (an item ID, any call),
 *             answerIncludes?: ['text'] (summary and kept claims that aren't failures),
 *             failureIncludes?: ['text'] (claims about a read that failed), maxModelCalls? },
 *   recording?: [model replies],                   // replay mode
 * }
 * agentConfig = the options the app passes to createAgent (chat, kvs, queue and api are replaced here).
 */
export async function runScenario(agentConfig, scenario, { chat, capKvs } = {}) {
  const recording = [];
  const replay = !chat;
  const model = replay ? scriptedChat(scenario.recording ?? []) : chat;
  const recorder = async (req) => {
    const res = await model(req);
    recording.push(res);
    return res;
  };
  const calls = [];
  // A write tool's precheck may read Jira or Confluence, which evals never touch (#49). A scenario can stand in
  // for it: a function, a reason string (refuses), or 'skip' to leave it out. With no entry the tool's own
  // precheck runs, so a pure rule keeps its coverage, and one that needs the network fails closed (refuses),
  // which shows up as a failing scenario rather than silently passing.
  const prechecks = scenario.prechecks ?? {};
  if (typeof prechecks !== 'object' || Array.isArray(prechecks)) throw new Error('prechecks must be an object of tool names');
  for (const [name, p] of Object.entries(prechecks)) {
    const t = agentConfig.tools.find((x) => x.name === name);
    if (!t?.precheck) throw new Error(`prechecks.${name}: ${t ? 'that tool has no precheck' : 'no such tool'}`);
    if (!(typeof p === 'function' || (typeof p === 'string' && p.trim()))) throw new Error(`prechecks.${name}: use a function, a reason string, or 'skip'`);
  }
  const precheckFor = (t) => {
    if (!Object.hasOwn(prechecks, t.name)) return t.precheck;
    const p = prechecks[t.name];
    if (p === 'skip') return undefined;
    return typeof p === 'function' ? p : async () => p;
  };
  const tools = agentConfig.tools.map((t) => ({
    ...t,
    precheck: precheckFor(t),
    run: async (args, ctx) => {
      if (!Object.hasOwn(scenario.fixtures ?? {}, t.name)) throw new Error(`no fixture for ${t.name}`);
      const f = scenario.fixtures[t.name];
      const out = typeof f === 'function' ? await f(args, ctx) : f;
      calls.push(t.name); // only calls that worked count
      return out;
    },
  }));
  const queue = memoryQueue();
  // Live runs count against the install's real daily cap: capKvs (the app's kvs) holds the cap keys.
  const mem = memoryKvs();
  const kvs = capKvs ? { ...mem, get: (k) => (k.startsWith('llm:cap') ? capKvs.get(k) : mem.get(k)), set: (k, v, o) => (k.startsWith('llm:cap') ? capKvs.set(k, v, o) : mem.set(k, v, o)) } : mem;
  const agent = createAgent({ ...agentConfig, tools, chat: recorder, kvs, queue, api: {}, log() {}, canApprove: () => true });
  const { runId } = await agent.start({ goal: scenario.goal, input: scenario.input ?? {}, startedBy: 'eval' });
  for (let guard = 0; guard < 20; guard++) {
    await drain(agent, queue);
    const run = await agent.get(runId);
    if (run.status !== 'awaiting_approval') break;
    for (const c of run.calls.filter((x) => x.state === 'ask')) {
      const choice = scenario.decisions?.[c.name] ?? 'approve';
      if (!['approve', 'reject'].includes(choice)) throw new Error(`decisions.${c.name} must be 'approve' or 'reject'`);
      const decide = choice === 'reject' ? agent.reject : agent.approve;
      await decide(runId, c.callId, { accountId: 'eval', reason: 'eval decision' });
    }
  }
  const run = await agent.get(runId);
  const result = check(scenario.expect ?? {}, run, calls);
  if (replay && model.remaining() > 0) result.failures.push(`${model.remaining()} recorded replies were not used`);
  return { name: scenario.name, pass: result.failures.length === 0, failures: result.failures, run, calls, recording };
}

function check(expect, run, calls) {
  const failures = [];
  const status = expect.status ?? 'done';
  if (run.status !== status) failures.push(`status ${run.status}${run.reason ? ` (${run.reason})` : ''}, expected ${status}`);
  if ((expect.grounded ?? true) && run.answer?.grounded !== true) failures.push('answer is not grounded');
  let i = 0;
  for (const want of expect.calls ?? []) {
    i = calls.indexOf(want, i);
    if (i < 0) { failures.push(`expected call ${want} (calls: ${calls.join(', ') || 'none'})`); break; }
    i += 1;
  }
  for (const t of expect.notCalled ?? []) if (calls.includes(t)) failures.push(`${t} must not run`);
  // Failure claims ("could not open X") are not evidence: they never satisfy cites or answerIncludes (#44).
  const evidence = (run.answer?.claims ?? []).filter((c) => !c.failed);
  const failedText = (run.answer?.claims ?? []).filter((c) => c.failed).map((c) => c.text).join(' ').toLowerCase();
  for (const s of expect.failureIncludes ?? []) if (!failedText.includes(s.toLowerCase())) failures.push(`no failure claim mentions "${s}"`);
  const cited = evidence.flatMap((c) => c.cites);
  for (const id of expect.cites ?? []) if (!cited.some((t) => t === id || t.endsWith(`:${id}`))) failures.push(`answer does not cite ${id}`);
  const text = [evidence.length ? run.answer?.summary : '', ...evidence.map((c) => c.text)].join(' ').toLowerCase();
  for (const s of expect.answerIncludes ?? []) if (!text.includes(s.toLowerCase())) failures.push(`answer lacks "${s}"`);
  if (expect.maxModelCalls && run.modelCalls > expect.maxModelCalls) failures.push(`${run.modelCalls} model calls, max ${expect.maxModelCalls}`);
  return { failures };
}

/** Runs every scenario and returns { passed, total, rate, results }. */
export async function runEvals(agentConfig, scenarios, opts = {}) {
  const results = [];
  for (const s of scenarios) results.push(await runScenario(agentConfig, s, opts));
  const passed = results.filter((r) => r.pass).length;
  return { passed, total: results.length, rate: results.length ? passed / results.length : 0, results };
}

// Constant-time comparison of a request secret (#40). Hashing first gives equal-length buffers.
const sameSecret = (given, expected) => typeof given === 'string' && timingSafeEqual(createHash('sha256').update(given).digest(), createHash('sha256').update(String(expected)).digest());

// Forge's per-site, per-minute token limit. The real text seen in the apps: "reached its limit of 500000 tokens
// for model anthropic.claude-sonnet-5". "token usage limit" covers the shorter wording in Tenure's report.
// "model token limit reached" is the LLM wrapper's own fallback reason (safeReason) for the same thing.
export const isTokenLimit = (text) => /token usage limit|limit of \d+ tokens|model token limit reached/i.test(String(text ?? ''));

const PENDING_TIMEOUT_MS = 330_000; // longer than the consumer's 300 s: a pending result older than this never came

/**
 * Live evals as queue-and-poll, behind a static web trigger (#32). A scenario can take longer than a web
 * trigger may run (HTTP 424), so the trigger only queues it; a queue consumer runs it and stores the result.
 *   GET ?scenario=n&start=<nonce> -> output "queued" ("notrun" if the queue refused it; "end" for a bad token or scenario)
 *   GET ?scenario=n               -> "pending", "pass", "fail", "notrun" (token limit or timed out) or "end" (never started)
 * Each start carries a nonce. A job whose nonce is no longer current (an older start, or a duplicate delivery)
 * does nothing, so a late result can't overwrite a newer run's. Details stay in Forge: logs, and KVS under
 * evals:status:<n>.
 */
// `checks(scenario)` runs the app's own checks (#37). Called before each run, it returns
// { scenario?, failures(result) }: `scenario` replaces the one to run (e.g. fixtures wrapped to log writes),
// and `failures(result)` returns extra failure strings, where result is runScenario's output
// ({ name, failures, run, calls, recording }). They count like the shared checks.
export function liveEvalHandlers({ agentConfig, scenarios, chat, kvs, queue, checks = () => ({}), token = () => process.env.EVAL_TOKEN, now = () => Date.now(), log: rawLog = (l) => console.log(JSON.stringify(l)) }) {
  const log = (l) => { try { rawLog(l); } catch {} }; // a broken logger must never turn a paid result into a fail
  const key = (n) => `evals:status:${n}`;
  const pick = (req) => {
    const t = token();
    const n = Number(req?.queryParameters?.scenario?.[0]);
    if (!t || !sameSecret(req?.headers?.['x-eval-token']?.[0], t) || !Number.isInteger(n) || !scenarios[n]) return null;
    return n;
  };
  // A job may run only while its own start is still pending: not after a newer start, not twice.
  const current = async (n, nonce) => { const s = await kvs.get(key(n)); return s?.state === 'pending' && s.nonce === nonce; };
  return {
    async trigger(req) {
      const n = pick(req);
      if (n === null) return { outputKey: 'end' };
      const nonce = req.queryParameters?.start?.[0];
      if (nonce !== undefined) {
        if (!/^[A-Za-z0-9_-]{6,64}$/.test(nonce)) return { outputKey: 'end' };
        await kvs.set(key(n), { state: 'pending', nonce, at: now() });
        try {
          await queue.push({ body: { evalScenario: n, nonce } });
        } catch (e) {
          await kvs.set(key(n), { state: 'notrun', nonce, at: now(), failures: [`queue push failed: ${e?.message ?? e}`] });
          return { outputKey: 'notrun' };
        }
        return { outputKey: 'queued' };
      }
      const s = await kvs.get(key(n));
      if (s?.state === 'pending' && now() - s.at > PENDING_TIMEOUT_MS) return { outputKey: 'notrun' }; // the consumer died or timed out
      return { outputKey: s?.state ?? 'end' };
    },
    async consumer(event) {
      const n = event?.body?.evalScenario;
      const nonce = event?.body?.nonce;
      if (!Number.isInteger(n) || !scenarios[n] || !(await current(n, nonce))) return; // stale or duplicate job
      // Claim the nonce before any model call. Forge redelivers a job whose consumer timed out (300 s) while the
      // first run may still be going; the redelivery finds the claim and spends nothing (#40).
      try {
        await kvs.set(`evals:claim:${n}:${nonce}`, 1, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 1, unit: 'DAYS' } });
      } catch (e) {
        // A KVS fault also skips: never risk a second paid run. The scenario then reads notrun after 330 s.
        log({ eval: n, skipped: isTaken(e) ? 'already claimed' : 'claim failed (KVS error)', errorType: e?.name ?? 'Error' });
        return;
      }
      let result;
      try {
        const app = checks(scenarios[n]) ?? {};
        const out = await runScenario(agentConfig, app.scenario ?? scenarios[n], { chat, capKvs: kvs });
        const { name, recording, run } = out;
        let extra;
        try {
          extra = app.failures?.(out) ?? [];
          if (!Array.isArray(extra)) extra = [`app checks returned ${typeof extra}, not a list`];
        } catch (e) {
          extra = [`app check threw: ${e?.message ?? e}`]; // keep the paid run's recording
        }
        const failures = [...out.failures, ...extra];
        const pass = failures.length === 0;
        const limited = !pass && (isTokenLimit(run.reason) || failures.some(isTokenLimit));
        result = { state: limited ? 'notrun' : pass ? 'pass' : 'fail', name, failures, reason: run.reason, answer: run.answer, usage: run.usage, costUsd: run.costUsd, recording };
        log({ eval: name, state: result.state, failures: failures.length }); // details (failures, answer) stay in KVS: no model text in logs
      } catch (e) {
        result = { state: isTokenLimit(e?.message) ? 'notrun' : 'fail', failures: [String(e?.message ?? e)], threw: true };
        log({ eval: n, state: result.state, errorType: e?.name ?? 'Error' });
      }
      // One cost line per scenario that actually ran (#43), so a live eval's spend is in forge logs. Logged before
      // the "still current?" check: a run a newer start replaced still spent money. Stale and redelivered jobs
      // returned before running and log nothing. Same shape the apps' wrappers used.
      // A run that threw may have spent money its cost can't show: say so rather than look like a free run.
      log({ evalCost: n, name: result.name ?? scenarios[n].name ?? null, state: result.state, costUsd: result.costUsd ?? null, tokensIn: result.usage?.in ?? null, tokensOut: result.usage?.out ?? null, ...(result.threw && { error: 'run threw; cost unknown' }) });
      if (!(await current(n, nonce))) return; // a newer start replaced this one while it ran
      try {
        await kvs.set(key(n), { ...result, nonce, at: now() });
      } catch (e) {
        try {
          await kvs.set(key(n), { state: result.state, failures: result.failures, nonce, at: now(), recordingNotSaved: String(e?.message) }); // e.g. over 240 KB
        } catch (e2) {
          log({ eval: n, state: result.state, resultNotSaved: e2?.name ?? 'Error' });
        }
      }
    },
  };
}
