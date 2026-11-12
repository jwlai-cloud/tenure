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
