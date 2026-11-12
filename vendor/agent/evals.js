// Golden-scenario evals. The same scenario runs two ways:
//   replay: recorded model replies, in `npm test` (fast, free)
//   live:   the real model, inside Forge (a web trigger in the app), to measure the pass rate
// Tools are replaced by the scenario's fixtures in both modes, so evals never touch a real site.
import { createAgent } from './index.js';
import { memoryKvs, memoryQueue, drain, scriptedChat } from './testing.js';

/**
 * scenario = {
 *   name, goal, input?,
 *   fixtures: { tool_name: (args) => result },   // stands in for each tool's run()
 *   decisions?: { tool_name: 'approve' | 'reject' }, // default approve
 *   expect: { status? (default 'done'), grounded? (default true), calls?: ['tool', ...] (successful calls,
 *             in order, others may sit between), notCalled?: [...], cites?: ['X-1'] (an item ID, any call),
 *             answerIncludes?: ['text'] (summary and kept claims), maxModelCalls? },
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
  const tools = agentConfig.tools.map((t) => ({
    ...t,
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
  const cited = (run.answer?.claims ?? []).flatMap((c) => c.cites);
  for (const id of expect.cites ?? []) if (!cited.some((t) => t === id || t.endsWith(`:${id}`))) failures.push(`answer does not cite ${id}`);
  const text = [run.answer?.summary, ...(run.answer?.claims ?? []).map((c) => c.text)].join(' ').toLowerCase();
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
