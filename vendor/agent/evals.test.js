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
  assert.deepEqual(run.cites, []);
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
