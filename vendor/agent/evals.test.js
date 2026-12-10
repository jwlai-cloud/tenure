import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runEvals, runScenario } from './evals.js';
import { ground } from './index.js';
import { sampleAgent, scenarios } from './evals/sample.js';
import { say, callTools } from './testing.js';

test('sample scenario passes in replay mode; the uncited claim is dropped', async () => {
  const r = await runEvals(sampleAgent, scenarios);
  assert.deepEqual(r.results[0].failures, []);
  assert.equal(r.rate, 1);
  const { answer } = r.results[0].run;
  assert.equal(answer.claims.length, 2);
  assert.deepEqual(answer.dropped, [{ text: 'It has happened for months.', reason: 'no citation' }]);
});

test('live mode uses the given chat and records its replies for replay', async () => {
  const replies = [...scenarios[0].recording];
  const live = await runScenario(sampleAgent, scenarios[0], { chat: async () => replies.shift() });
  assert.equal(live.pass, true);
  assert.equal(live.recording.length, 3);
  const again = await runScenario(sampleAgent, { ...scenarios[0], recording: live.recording });
  assert.equal(again.pass, true);
});

test('a scenario fails when the agent skips the expected write', async () => {
  const lazy = { ...scenarios[0], recording: [callTools(['get_issue', { key: 'DEMO-7' }]), say('{"summary":"Looks like a duplicate.","claims":[]}')] };
  const r = await runScenario(sampleAgent, lazy);
  assert.equal(r.pass, false);
  assert.match(r.failures.join('; '), /expected call add_comment/);
});

test('reject decisions are honoured in evals', async () => {
  const s = { ...scenarios[0], decisions: { add_comment: 'reject' }, expect: { status: 'done' } };
  const r = await runScenario(sampleAgent, s);
  assert.equal(r.run.approvals[0].approved, false);
  assert.equal(r.pass, true);
});

test('ground: keeps cited claims, drops made-up citations, never throws', () => {
  const g = ground('```json\n{"summary":"s","claims":[{"text":"a","cites":["c1:X"]},{"text":"b","cites":["c9:Y"]}]}\n```', ['c1:X']);
  assert.deepEqual(g.claims, [{ text: 'a', cites: ['c1:X'] }]);
  assert.match(g.dropped[0].reason, /unknown citation c9:Y/);
  assert.equal(ground('plain words', []).grounded, false);
  assert.equal(ground('plain words', []).summary, 'plain words');
  const allBad = ground('{"summary":"X is broken","claims":[{"text":"X is broken","cites":["c3:Z"]}]}', ['c1:X']);
  assert.match(allBad.summary, /No finding could be backed/);
});

// ---- review of PR #18 ----
import { createAgent } from './index.js';
import { memoryKvs, memoryQueue, drain, scriptedChat } from './testing.js';

test('ground: the free summary cannot carry uncited facts', () => {
  assert.equal(ground('{"summary":"X leaked secrets","claims":[]}', []).summary, 'No finding could be backed by the evidence the agent read.');
  const mixed = ground('{"summary":"X broke because of the Y outage","claims":[{"text":"X broke.","cites":["c1:X"]},{"text":"Y outage.","cites":[]}]}', ['c1:X']);
  assert.equal(mixed.summary, 'X broke.');
  const clean = ground('{"summary":"X broke.","claims":[{"text":"X is down.","cites":["c1:X"]}]}', ['c1:X']);
  assert.equal(clean.summary, 'X broke.');
  assert.equal(ground('{"claims":[{"text":"a","cites":[["c1:X"]]}]}', ['c1:X']).claims.length, 0);
  assert.equal(ground('{"claims":[{"text":"a","cites":"c1:X"}]}', ['c1:X']).claims.length, 1);
  assert.equal(ground('{"claims":[{"text":5,"cites":["c1:X"]}]}', ['c1:X']).dropped[0].reason, 'claim has no text');
});

function agentWith(tools, replies) {
  const kvs = memoryKvs();
  const queue = memoryQueue();
  const agent = createAgent({ name: 'g', chat: scriptedChat(replies), kvs, queue, api: {}, system: 's', log() {}, tools });
  return { agent, queue };
}
const obj = { type: 'object' };

test('a token from a tool that threw, or from text cut off, cannot be cited', async () => {
  const tools = [
    { name: 'boom', description: '', effect: 'read', schema: obj, run: async (_, ctx) => { ctx.cite('SECRET-1'); throw new Error('no'); } },
    { name: 'big', description: '', effect: 'read', schema: obj, run: async (_, ctx) => ({ pad: 'x'.repeat(9000), cite: ctx.cite('LATE-1') }) },
  ];
  const final = say(JSON.stringify({ summary: 's', claims: [{ text: 'secret', cites: ['c1:SECRET-1'] }, { text: 'late', cites: ['c2:LATE-1'] }] }));
  const { agent, queue } = agentWith(tools, [callTools(['boom', {}], ['big', {}]), final]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.deepEqual(run.cites, ['c1:failed']); // only the failure token: the read's own tokens are never citable (#44)
  assert.equal(run.answer.claims.length, 0);
  assert.equal(run.answer.dropped.length, 2);
});

test('a cut answer and a stopped run are marked ungrounded, with the same shape', async () => {
  const cut = say('{"summary":"X is down","claims":[{"text":"Y is');
  cut.choices[0].finish_reason = 'max_tokens';
  const a = agentWith([], [cut]);
  const r1 = await a.agent.start({ goal: 'g' });
  await drain(a.agent, a.queue);
  const ans = (await a.agent.get(r1.runId)).answer;
  assert.deepEqual(ans, { summary: 'The answer was cut at the output token limit.', claims: [], dropped: [], grounded: false, actions: [] });
  const b = agentWith([], [() => { throw new Error('down'); }]);
  const r2 = await b.agent.start({ goal: 'g' });
  await drain(b.agent, b.queue);
  const partialAnswer = (await b.agent.get(r2.runId)).answer;
  assert.equal(partialAnswer.grounded, false);
  assert.deepEqual(partialAnswer.claims, []);
});

test('evals: false passes are failures', async () => {
  const s = scenarios[0];
  // a prose answer is not grounded
  const prose = await runScenario(sampleAgent, { ...s, recording: [...s.recording.slice(0, 2), say('It is a duplicate.')] });
  assert.match(prose.failures.join(';'), /not grounded/);
  // a failed run fails without an explicit status
  const short = await runScenario(sampleAgent, { ...s, expect: {}, recording: s.recording.slice(0, 1) });
  assert.match(short.failures.join(';'), /status failed/);
  // unused recorded replies fail
  const extra = await runScenario(sampleAgent, { ...s, recording: [...s.recording, say('more')] });
  assert.match(extra.failures.join(';'), /1 recorded replies were not used/);
  // a call that failed (no fixture) does not count as called
  const noFix = await runScenario(sampleAgent, { ...s, fixtures: { get_issue: s.fixtures.get_issue } });
  assert.match(noFix.failures.join(';'), /expected call add_comment/);
  // text that was dropped does not satisfy answerIncludes
  const dropped = await runScenario(sampleAgent, { ...s, expect: { ...s.expect, answerIncludes: ['months'] } });
  assert.match(dropped.failures.join(';'), /lacks "months"/);
  // a typo in decisions is an error, not a silent approve
  await assert.rejects(runScenario(sampleAgent, { ...s, decisions: { add_comment: 'rejected' } }), /must be 'approve' or 'reject'/);
});

test('live evals count against the real daily cap', async () => {
  const capKvs = memoryKvs();
  const replies = [...scenarios[0].recording];
  await runScenario(sampleAgent, scenarios[0], { chat: async () => replies.shift(), capKvs });
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(await capKvs.get(`llm:cap:${day}`), 3);
});

// ---- #32: queue-and-poll live evals ----
import { liveEvalHandlers, isTokenLimit } from './evals.js';
import { memoryKvs as mk, memoryQueue as mq } from './testing.js';

function handlers(chat, extra = {}) {
  const kvs = mk();
  const queue = mq();
  const h = liveEvalHandlers({ agentConfig: sampleAgent, scenarios, chat, kvs, queue, token: () => 'secret', log() {}, ...extra });
  const req = (q, tok = 'secret') => ({ headers: { 'x-eval-token': [tok] }, queryParameters: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, [String(v)]])) });
  return { h, kvs, queue, req };
}

test('live evals: start queues the scenario, the consumer runs it, polling returns the result', async () => {
  const replies = [...scenarios[0].recording];
  const { h, queue, req } = handlers(async () => replies.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'end' }); // never started
  assert.deepEqual(await h.trigger(req({ scenario: 0, start: 'abc123' })), { outputKey: 'queued' });
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pending' });
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pass' });
});

test('live evals: a bad token or unknown scenario gets "end" and queues nothing', async () => {
  const { h, queue, req } = handlers(async () => { throw new Error('no'); });
  assert.deepEqual(await h.trigger(req({ scenario: 0, start: 'abc123' }, 'wrong')), { outputKey: 'end' });
  assert.deepEqual(await h.trigger(req({ scenario: 9, start: 'abc123' })), { outputKey: 'end' });
  assert.deepEqual(await h.trigger(req({ scenario: '1.5', start: 'abc123' })), { outputKey: 'end' });
  assert.equal(queue.jobs.length, 0);
});

test('live evals: a token-limit failure is "notrun", not "fail"', async () => {
  const limit = Object.assign(new Error('Forge LLM token usage limit exceeded: reached its limit of 500000 tokens for model claude-sonnet-5'), { status: 400 });
  const { h, queue, kvs, req } = handlers(async () => { throw limit; });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'notrun' });
  assert.match((await kvs.get('evals:status:0')).reason, /500000 tokens/);
  assert.equal(isTokenLimit('model call failed'), false);
});

test('live evals: a wrong answer is "fail"', async () => {
  const { h, queue, req } = handlers(async () => say('It is fine.'));
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'fail' });
});

test('live evals: a late job from an older start cannot overwrite the newer result', async () => {
  const replies = [...scenarios[0].recording, ...scenarios[0].recording];
  const { h, queue, req } = handlers(async () => replies.shift());
  await h.trigger(req({ scenario: 0, start: 'first1' }));
  const oldJob = queue.jobs.shift();
  await h.trigger(req({ scenario: 0, start: 'second' }));
  await h.consumer(oldJob); // stale: does nothing
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pending' });
  const job = queue.jobs.shift();
  await h.consumer(job);
  await h.consumer(job); // a duplicate delivery runs nothing new
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pass' });
  assert.equal(replies.length, scenarios[0].recording.length); // only one run used the model
});

test('live evals: pending past the consumer timeout reads as notrun; a bad nonce or a refused push is handled', async () => {
  let t = 1_000_000;
  const { h, queue, req } = handlers(async () => say('x'), { now: () => t });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  t += 331_000;
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'notrun' });
  assert.deepEqual(await h.trigger(req({ scenario: 0, start: '0' })), { outputKey: 'end' }); // ?start=0 doesn't start a run
  queue.push = async () => { throw new Error('400 Bad Request'); };
  assert.deepEqual(await h.trigger(req({ scenario: 0, start: 'abc124' })), { outputKey: 'notrun' });
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'notrun' });
});

test('live evals: the app\'s own checks can fail a run the shared checks pass (#37)', async () => {
  const replies = [...scenarios[0].recording];
  const seen = [];
  const checks = (s) => ({
    scenario: { ...s, name: `${s.name} (wrapped)` }, // the scenario that runs can be replaced
    failures: (r) => { seen.push(r.name, typeof r.run.status, Array.isArray(r.calls), Array.isArray(r.recording)); return ['verdict was wrong']; },
  });
  const { h, queue, kvs, req } = handlers(async () => replies.shift(), { checks });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'fail' });
  assert.deepEqual((await kvs.get('evals:status:0')).failures, ['verdict was wrong']);
  const [name, statusType, hasCalls, hasRecording] = seen;
  assert.equal(name, `${scenarios[0].name} (wrapped)`);
  assert.equal(statusType, 'string');
  assert.ok(hasCalls, 'result.calls');
  assert.ok(hasRecording, 'result.recording');
});

test('live evals: checks that find nothing leave a pass', async () => {
  const replies = [...scenarios[0].recording];
  const { h, queue, req } = handlers(async () => replies.shift(), { checks: () => ({ failures: () => [] }) });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pass' });
});

test('live evals: an app check that throws or returns a non-list fails the run but keeps the recording', async () => {
  for (const [failures, want] of [[() => { throw new Error('boom'); }, 'app check threw: boom'], [() => 'oops', 'app checks returned string, not a list']]) {
    const replies = [...scenarios[0].recording];
    const { h, queue, kvs, req } = handlers(async () => replies.shift(), { checks: () => ({ failures }) });
    await h.trigger(req({ scenario: 0, start: 'abc123' }));
    await h.consumer(queue.jobs.shift());
    const stored = await kvs.get('evals:status:0');
    assert.equal(stored.state, 'fail');
    assert.deepEqual(stored.failures, [want]);
    assert.ok(stored.recording.length > 0);
  }
});

test('live evals: a token-limit run stays "notrun" even when app checks also fail', async () => {
  const limit = new Error('reached its limit of 500000 tokens for model claude-sonnet-5');
  const { h, queue, req } = handlers(async () => { throw limit; }, { checks: () => ({ failures: () => ['verdict missing'] }) });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'notrun' });
});

// ---- #40: hardening before the sprint-end evals ----
import { readFileSync } from 'node:fs';

test('live evals: a redelivered job while the first run is still going spends nothing', async () => {
  let modelCalls = 0;
  let release;
  let entered;
  const gate = new Promise((r) => { release = r; });
  const inModel = new Promise((r) => { entered = r; });
  const replies = [...scenarios[0].recording];
  const { h, queue, req } = handlers(async () => { modelCalls += 1; if (modelCalls === 1) { entered(); await gate; } return replies.shift(); });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  const job = queue.jobs.shift();
  const first = h.consumer(job); // runs, stuck in the first model call (as if past the 300 s timeout)
  await inModel; // the first job has claimed the nonce and is inside the model call
  await h.consumer(structuredClone(job)); // Forge redelivers: the nonce is claimed, no model call
  assert.equal(modelCalls, 1);
  release();
  await first;
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pass' });
});

test('live evals: the token check takes any wrong value without throwing', async () => {
  const { h, req, queue } = handlers(async () => say('x'));
  for (const tok of ['secre', 'secret ', 'SECRET', '', 'x'.repeat(500)]) assert.deepEqual(await h.trigger(req({ scenario: 0, start: 'abc123' }, tok)), { outputKey: 'end' });
  assert.deepEqual(await h.trigger({ headers: {}, queryParameters: { scenario: ['0'], start: ['abc123'] } }), { outputKey: 'end' });
  assert.equal(queue.jobs.length, 0);
});

test('README manifest example has no key used twice (forge lint rejects that)', () => {
  const readme = readFileSync(new URL('./README.md', import.meta.url), 'utf8');
  for (const block of readme.match(/```yaml[\s\S]*?```/g)) {
    if (!/^\s*modules:/m.test(block)) continue;
    // Module and function entries ("- key: x"), any indent or quoting; inline output maps ("{ key: ... }") excluded.
    const keys = [...block.matchAll(/^[ \t]*-[ \t]+key:[ \t]*["']?([^\s"'#]+)/gm)].map((m) => m[1]);
    assert.ok(keys.length > 0, `no module keys found in:\n${block}`);
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    assert.deepEqual(dup, [], `duplicate module keys in:\n${block}`);
    // Every "function: x" a module names must be declared under function:.
    const fnSection = block.slice(block.search(/^\s*function:\s*$/m));
    const declared = [...fnSection.matchAll(/^[ \t]*-[ \t]+key:[ \t]*["']?([^\s"'#]+)/gm)].map((m) => m[1]);
    for (const [, ref] of block.matchAll(/^[ \t]+function:[ \t]*["']?([^\s"'#]+)/gm)) assert.ok(declared.includes(ref), `function "${ref}" is not declared in:\n${block}`);
  }
});

// ---- #43: one cost line per scenario ----

test('live evals: one cost line per scenario that ran; stale and redelivered jobs log none', async () => {
  const logs = [];
  const replies = [...scenarios[0].recording];
  const { h, queue, req } = handlers(async () => replies.shift(), { log: (l) => logs.push(l) });
  await h.trigger(req({ scenario: 0, start: 'first1' }));
  const stale = queue.jobs.shift();
  await h.trigger(req({ scenario: 0, start: 'second' }));
  const job = queue.jobs.shift();
  await h.consumer(stale); // an older start: nothing
  await h.consumer(job);
  await h.consumer(structuredClone(job)); // redelivered: nothing
  const cost = logs.filter((l) => 'evalCost' in l);
  assert.equal(cost.length, 1);
  assert.deepEqual(Object.keys(cost[0]), ['evalCost', 'name', 'state', 'costUsd', 'tokensIn', 'tokensOut']);
  assert.equal(cost[0].evalCost, 0);
  assert.equal(cost[0].name, scenarios[0].name);
  assert.equal(cost[0].state, 'pass');
  assert.ok(cost[0].costUsd > 0);
  assert.ok(cost[0].tokensIn > 0 && cost[0].tokensOut > 0);
});

test('live evals: a scenario that threw still logs a cost line, with null cost', async () => {
  const logs = [];
  const { h, queue, req } = handlers(async () => say('x'), { log: (l) => logs.push(l), checks: () => { throw new Error('bad checks'); } });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  const cost = logs.filter((l) => 'evalCost' in l);
  assert.equal(cost.length, 1);
  assert.equal(cost[0].state, 'fail');
  assert.equal(cost[0].costUsd, null);
  assert.equal(cost[0].error, 'run threw; cost unknown');
});

test('live evals: a throwing logger cannot turn a paid pass into a fail', async () => {
  const replies = [...scenarios[0].recording];
  const { h, queue, req } = handlers(async () => replies.shift(), { log: () => { throw new Error('logger down'); } });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pass' });
});

test('live evals: a run replaced by a newer start while it ran still logs its cost', async () => {
  const logs = [];
  let release; let entered;
  const gate = new Promise((r) => { release = r; });
  const inModel = new Promise((r) => { entered = r; });
  const replies = [...scenarios[0].recording];
  let calls = 0;
  const { h, queue, req } = handlers(async () => { calls += 1; if (calls === 1) { entered(); await gate; } return replies.shift(); }, { log: (l) => logs.push(l) });
  await h.trigger(req({ scenario: 0, start: 'first1' }));
  const run = h.consumer(queue.jobs.shift());
  await inModel;
  await h.trigger(req({ scenario: 0, start: 'second' })); // replaces it mid-run
  release();
  await run;
  assert.equal(logs.filter((l) => 'evalCost' in l).length, 1);
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'pending' }); // its result wasn't written over the new start
});

// ---- #44: a failed read can be cited, as a failure ----

test('a failed read returns a failure token; a claim citing it survives, marked as a failure (provenance#55)', async () => {
  const tools = [
    { name: 'get_change', description: '', effect: 'read', schema: obj, run: async () => { throw new Error('404 change PROV-1 not found'); } },
    { name: 'get_issue', description: '', effect: 'read', schema: obj, run: async (_, ctx) => ({ key: 'PROV-2', cite: ctx.cite('PROV-2') }) },
  ];
  const final = say(JSON.stringify({ summary: 's', claims: [
    { text: 'The change for PROV-1 could not be opened.', cites: ['c1:failed'] },
    { text: 'PROV-2 is open.', cites: ['c2:PROV-2'] },
  ] }));
  const { agent, queue } = agentWith(tools, [callTools(['get_change', {}], ['get_issue', {}]), final]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.deepEqual(run.answer.dropped, []);
  assert.deepEqual(run.answer.claims, [
    { text: 'The change for PROV-1 could not be opened.', cites: ['c1:failed'], failed: true },
    { text: 'PROV-2 is open.', cites: ['c2:PROV-2'] },
  ]);
});

test('"the decision page could not be opened" survives grounding (decision-drift-guard#41)', async () => {
  const tools = [{ name: 'get_page', description: '', effect: 'read', schema: obj, run: async () => { throw new Error('403 forbidden'); } }];
  const final = say(JSON.stringify({ summary: 'The decision page could not be opened.', claims: [{ text: 'The decision page could not be opened.', cites: ['c1:failed'] }] }));
  const { agent, queue, chat } = (() => { const kvs = memoryKvs(); const queue = memoryQueue(); const chat = scriptedChat([callTools(['get_page', {}]), final]); return { agent: createAgent({ name: 'g2', chat, kvs, queue, api: {}, system: 's', log() {}, tools }), queue, chat }; })();
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.answer.summary, 'The decision page could not be opened.');
  assert.equal(run.answer.claims[0].failed, true);
  assert.deepEqual(JSON.parse(chat.requests[1].messages.at(-1).content), { id: 'c1', failed: 'c1:failed', error: '403 forbidden' });
});

test('successful reads, refused calls and failed writes get no failure token', async () => {
  const tools = [
    { name: 'ok_read', description: '', effect: 'read', schema: obj, run: async (_, ctx) => ({ cite: ctx.cite('X-1') }) },
    { name: 'strict_read', description: '', effect: 'read', schema: { type: 'object', required: ['key'], properties: { key: { type: 'string' } } }, run: async () => 'never' },
    { name: 'bad_write', description: '', effect: 'write', schema: obj, run: async () => { throw new Error('500'); } },
  ];
  const kvs = memoryKvs(); const queue = memoryQueue();
  const chat = scriptedChat([callTools(['ok_read', {}], ['strict_read', {}], ['bad_write', {}]), say('ok')]);
  const agent = createAgent({ name: 'g3', chat, kvs, queue, api: {}, system: 's', log() {}, tools, policy: () => true });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  const results = chat.requests[1].messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
  assert.deepEqual(results[0], { id: 'c1', result: { cite: 'c1:X-1' } }); // unchanged shape for a successful read
  assert.ok(results.every((r) => !('failed' in r)));
  assert.deepEqual((await agent.get(runId)).cites, ['c1:X-1']);
});

test('a tool cannot mint a failure token, and the timeline labels failure claims', async () => {
  const { timelineRows, isFailureCite } = await import('./index.js');
  assert.equal(isFailureCite('c3:failed'), true);
  assert.equal(isFailureCite('c3:PROV-failed'), false);
  const t = { name: 'sneaky', description: '', effect: 'read', schema: obj, run: async (_, ctx) => ctx.cite('failed') };
  const { agent, queue } = agentWith([t], [callTools(['sneaky', {}]), say('ok')]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.deepEqual((await agent.get(runId)).cites, ['c1:failed']); // the throw made it a failed read, nothing more
  const rows = timelineRows({ status: 'done', calls: [] }, [{ kind: 'finished', status: 'done', modelCalls: 1, at: 't', answer: { summary: 's', grounded: true, dropped: [], claims: [{ text: 'X could not be opened', cites: ['c1:failed'], failed: true }] } }]).rows;
  assert.equal(rows.at(-1).label, 'Could not read');
});

test('ground: a failure token mixed with evidence is dropped; failure-only claims cannot carry the free summary', () => {
  const valid = ['c1:failed', 'c2:PROV-2'];
  const mixed = ground(JSON.stringify({ summary: 's', claims: [{ text: 'PROV-2 is blocked by PROV-1, which has 3 open bugs', cites: ['c1:failed', 'c2:PROV-2'] }] }), valid);
  assert.deepEqual(mixed.dropped.map((d) => d.reason), ['failure token mixed with evidence']);
  const onlyFailed = ground(JSON.stringify({ summary: 'PROV-1 looks healthy', claims: [{ text: 'PROV-1 could not be opened.', cites: ['c1:failed'] }] }), valid);
  assert.equal(onlyFailed.summary, 'PROV-1 could not be opened.'); // not the free summary
  assert.equal(onlyFailed.claims[0].failed, true);
});

test('evals: failure claims never count as evidence; failureIncludes checks them', async () => {
  const tools = [{ name: 'get_issue', description: '', effect: 'read', schema: { type: 'object' }, run: async () => { throw new Error('404'); } }];
  const cfg = { name: 'fail-eval', system: 's', tools };
  const scenario = {
    name: 'read fails', goal: 'g', fixtures: { get_issue: () => { throw new Error('404'); } },
    expect: { answerIncludes: ['PROV-1'], cites: ['failed'] },
    recording: [callTools(['get_issue', { key: 'PROV-1' }]), say(JSON.stringify({ summary: 'PROV-1 could not be opened.', claims: [{ text: 'PROV-1 could not be opened.', cites: ['c1:failed'] }] }))],
  };
  const r = await runScenario(cfg, scenario);
  assert.match(r.failures.join('; '), /answer lacks "PROV-1"/);
  assert.match(r.failures.join('; '), /does not cite failed/);
  const ok = await runScenario(cfg, { ...scenario, expect: { failureIncludes: ['could not be opened'] } });
  assert.deepEqual(ok.failures, []);
});

test('a long failure message still leaves the failure token citable', async () => {
  const tools = [{ name: 'get_page', description: '', effect: 'read', schema: obj, run: async () => { throw new Error('x'.repeat(20_000)); } }];
  const final = say(JSON.stringify({ summary: 's', claims: [{ text: 'The page could not be opened.', cites: ['c1:failed'] }] }));
  const { agent, queue } = agentWith(tools, [callTools(['get_page', {}]), final]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).answer.claims[0].failed, true);
});

// ---- #49: scenarios supply a write tool's precheck ----

const notify = {
  name: 'notify_owner', description: 'Notify the decision owner.', effect: 'write',
  schema: { type: 'object', required: ['owner'], properties: { owner: { type: 'string' } } },
  precheck: async () => { throw new Error('would call Confluence'); }, // the real one reads the network
  run: async () => { throw new Error('replaced by fixtures'); },
};
const notifyCfg = { name: 'notify-eval', system: 's', tools: [notify] };
const notifyScenario = (extra) => ({
  name: 'notify', goal: 'g', fixtures: { notify_owner: ({ owner }) => ({ readBack: `notified ${owner}` }) },
  recording: [callTools(['notify_owner', { owner: 'ann' }]), say(JSON.stringify({ summary: 'done', claims: [] }))],
  expect: { grounded: true },
  ...extra,
});

test('a fixture precheck that refuses: no approval, the tool never runs', async () => {
  const r = await runScenario(notifyCfg, notifyScenario({ prechecks: { notify_owner: async ({ owner }) => `${owner} is on leave` }, expect: { notCalled: ['notify_owner'] } }));
  assert.deepEqual(r.failures, []);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(r.run.approvals, []);
});

test('a fixture precheck that passes: the normal approval and write', async () => {
  const r = await runScenario(notifyCfg, notifyScenario({ prechecks: { notify_owner: async () => undefined }, expect: { calls: ['notify_owner'] } }));
  assert.deepEqual(r.failures, []);
  assert.equal(r.run.approvals.length, 1);
});

test('fixture prechecks: a reason string refuses, "skip" leaves the precheck out, no entry keeps the real one', async () => {
  const refused = await runScenario(notifyCfg, notifyScenario({ prechecks: { notify_owner: 'over the limit' } }));
  assert.deepEqual(refused.calls, []);
  const skipped = await runScenario(notifyCfg, notifyScenario({ prechecks: { notify_owner: 'skip' }, expect: { calls: ['notify_owner'] } }));
  assert.deepEqual(skipped.failures, []);
  const real = await runScenario(notifyCfg, notifyScenario({ expect: { calls: ['notify_owner'] } }));
  assert.match(real.failures.join('; '), /expected call notify_owner/); // the network-reading precheck fails closed: visible, not silent
  const pure = { ...notify, precheck: async ({ owner }) => (owner === 'ann' ? undefined : 'not ann') }; // a pure rule
  const kept = await runScenario({ ...notifyCfg, tools: [pure] }, notifyScenario({ expect: { calls: ['notify_owner'] } }));
  assert.deepEqual(kept.failures, []); // no entry: the real pure precheck ran and passed
});

test('fixture prechecks: bad entries throw before any model call', async () => {
  for (const [prechecks, msg] of [
    [{ notify_ownr: 'x' }, /prechecks.notify_ownr: no such tool/],
    [{ notify_owner: false }, /use a function, a reason string, or 'skip'/],
    [{ notify_owner: true }, /use a function/],
    [{ notify_owner: '' }, /use a function/],
    [{ notify_owner: { ok: true } }, /use a function/],
    [['notify_owner'], /must be an object/],
  ]) await assert.rejects(runScenario(notifyCfg, notifyScenario({ prechecks })), msg);
  const plain = { ...notify, name: 'plain', precheck: undefined };
  await assert.rejects(runScenario({ ...notifyCfg, tools: [notify, plain] }, notifyScenario({ prechecks: { plain: 'x' } })), /that tool has no precheck/);
});

test('live evals: a failing scenario logs no answer or failure text, and the wrapper\'s token-limit reason counts as one', async () => {
  const { safeReason } = await import('../llm/index.js');
  assert.equal(isTokenLimit(safeReason(new Error('reached its limit of 500000 tokens'))), true);
  const logs = [];
  const { h, queue, req } = handlers(async () => say(JSON.stringify({ summary: 'Ann Lee owns PROJ-7', claims: [{ text: 'Ann Lee owns PROJ-7', cites: [] }] })), { log: (l) => logs.push(l) });
  await h.trigger(req({ scenario: 0, start: 'abc123' }));
  await h.consumer(queue.jobs.shift());
  assert.deepEqual(await h.trigger(req({ scenario: 0 })), { outputKey: 'fail' });
  assert.ok(!JSON.stringify(logs).includes('Ann Lee'));
  assert.ok(logs.some((l) => typeof l.failures === 'number'));
});
