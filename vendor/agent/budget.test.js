import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, timelineRows } from './index.js';
import { memoryKvs, memoryQueue, drain, scriptedChat, say, callTools } from './testing.js';

const getIssue = {
  name: 'get_issue', description: 'Read one work item.', effect: 'read',
  schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  run: async ({ key }, ctx) => ({ key, cite: ctx.cite(key) }),
};
const addComment = {
  name: 'add_comment', description: 'Comment.', effect: 'write',
  schema: { type: 'object', properties: { key: { type: 'string' }, body: { type: 'string' } }, required: ['key', 'body'] },
  run: async ({ body }) => ({ commentId: '10001', readBack: body }),
};
const make = (chat, extra = {}) => {
  const kvs = extra.kvs ?? memoryKvs();
  const queue = memoryQueue();
  return { kvs, queue, agent: createAgent({ name: 'b', chat, kvs, queue, api: {}, tools: [getIssue, addComment], system: 's', log() {}, ...extra }) };
};

test('token budget stops the run with a partial answer', async () => {
  const chat = scriptedChat([callTools(['get_issue', { key: 'X-1' }]), callTools(['get_issue', { key: 'X-1' }]), say('never')]);
  const { agent, queue } = make(async (req) => ({ ...(await chat(req)), usage: { input_tokens: 600, output_tokens: 0 } }), { budget: { maxTokens: 1000 } });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'stopped');
  assert.match(run.reason, /token budget of 1000/);
  assert.equal(run.modelCalls, 2);
});

test('daily cap: concurrent runs never pass it, and a capped run stops with a reason', async () => {
  const kvs = memoryKvs();
  const realSet = kvs.set;
  kvs.set = async (k, v, o) => { await new Promise((r) => setTimeout(r, Math.random() * 2)); return realSet(k, v, o); };
  let calls = 0;
  const chat = async () => { calls += 1; return say('ok'); };
  const { agent, queue } = make(chat, { kvs, dailyCap: 5 });
  const ids = await Promise.all(Array.from({ length: 12 }, (_, i) => agent.start({ goal: `g${i}`, startedBy: 'u1' })));
  await Promise.all(queue.jobs.splice(0).map((j) => agent.step(j)));
  assert.equal(calls, 5);
  const runs = await Promise.all(ids.map(({ runId }) => agent.get(runId)));
  assert.equal(runs.filter((r) => r.status === 'done').length, 5);
  const capped = runs.filter((r) => r.status === 'stopped');
  assert.equal(capped.length, 7);
  assert.match(capped[0].reason, /daily cap of 5 model calls/);
});

test('every step is kept as an audit record and rendered as timeline rows', async () => {
  const chat = scriptedChat([
    callTools(['get_issue', { key: 'X-1' }]),
    callTools(['add_comment', { key: 'X-1', body: 'Duplicate of X-2' }]),
    say('Marked X-1 as a duplicate.'),
  ]);
  const { agent, queue } = make(chat);
  const { runId } = await agent.start({ goal: 'Triage X-1', startedBy: 'u1' });
  await drain(agent, queue);

  let view = timelineRows(await agent.get(runId), await agent.trace(runId));
  assert.equal(view.status, 'awaiting_approval');
  assert.deepEqual(view.pending.map((p) => p.tool), ['add_comment']);

  await agent.approve(runId, 'c2', { accountId: 'u1' });
  await drain(agent, queue);
  const trace = await agent.trace(runId);
  assert.deepEqual(trace.map((e) => e.kind), ['started', 'model', 'tool', 'model', 'decision', 'tool', 'model', 'finished']);
  assert.equal(trace[1].tokensIn, 100);

  view = timelineRows(await agent.get(runId), trace);
  assert.deepEqual(view.rows.map((r) => r.label), [
    'Started', 'Looked at get_issue', 'Proposed add_comment', 'Approved by', 'Changed: add_comment', 'Read back', 'Answered', 'Not grounded',
  ]);
  assert.equal(view.rows.at(-3).text, 'Duplicate of X-2');
  assert.equal(view.pending.length, 0);
  assert.equal(view.costUsd, 0.0018);
});

test('timeline shows rejected and failed steps', async () => {
  const chat = scriptedChat([
    callTools(['get_issue', { key: 7 }], ['add_comment', { key: 'X-1', body: 'hi' }]),
    say('ok'),
  ]);
  const { agent, queue } = make(chat);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await agent.reject(runId, 'c2', { accountId: 'u1', reason: 'No' });
  await drain(agent, queue);
  const labels = timelineRows(await agent.get(runId), await agent.trace(runId)).rows.map((r) => `${r.label}|${r.tone}`);
  assert.ok(labels.includes('Failed get_issue|removed'));
  assert.ok(labels.includes('Rejected by|removed'));
  assert.ok(!labels.some((l) => l.startsWith('Changed')));
});

test('a failed save cannot leave a contradicting trace event behind', async () => {
  const kvs = memoryKvs();
  const realSet = kvs.set;
  let fail = true;
  kvs.set = async (k, v, o) => {
    if (fail && k.includes(':m:') && v.length > 1) { fail = false; throw new Error('kvs timeout'); }
    return realSet(k, v, o);
  };
  const chat = scriptedChat([say('first answer')]);
  const { agent, queue } = make(chat, { kvs, dailyCap: 1 });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  const job = queue.jobs.shift();
  await assert.rejects(agent.step(job)); // model answered, the save failed
  await agent.step(job); // Forge retry: the slot is gone, so this attempt stops at the cap
  const run = await agent.get(runId);
  assert.equal(run.status, 'stopped');
  const finished = (await agent.trace(runId)).filter((e) => e.kind === 'finished');
  assert.deepEqual(finished.map((e) => e.status), ['stopped']);
});

test('a storage error while claiming a daily slot is retried, not a failed run', async () => {
  const kvs = memoryKvs();
  const realGet = kvs.get;
  let fail = true;
  kvs.get = async (k) => { if (fail && k.startsWith('llm:cap:')) { fail = false; throw new Error('kvs 503'); } return realGet(k); };
  const { agent, queue } = make(scriptedChat([say('ok')]), { kvs });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  const job = queue.jobs.shift();
  await assert.rejects(agent.step(job), /kvs 503/);
  await agent.step(job);
  assert.equal((await agent.get(runId)).status, 'done');
});

test('trace pages through more than 100 events', async () => {
  const many = Array.from({ length: 13 }, () => callTools(...Array.from({ length: 8 }, () => ['get_issue', { key: 'X-1' }])));
  const { agent, queue } = make(scriptedChat([...many, say('ok')]), { budget: { maxSteps: 20 } });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue, 200);
  const trace = await agent.trace(runId);
  assert.ok(trace.length > 100, `only ${trace.length} events`);
  assert.equal(trace.at(-1).kind, 'finished');
});

test('tool events keep no raw result, only the read-back', async () => {
  const chat = scriptedChat([callTools(['get_issue', { key: 'X-1' }]), say('ok')]);
  const { agent, queue } = make(chat);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  const tool = (await agent.trace(runId)).find((e) => e.kind === 'tool');
  assert.equal('result' in tool, false);
});

test('a run stopped by the daily cap before any model call shows no "Not grounded" badge (#39)', async () => {
  let calls = 0;
  const { agent, queue } = make(async () => { calls += 1; return say('x'); }, { dailyCap: 0 });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.equal(calls, 0);
  const view = timelineRows(await agent.get(runId), await agent.trace(runId));
  assert.equal(view.status, 'stopped');
  assert.deepEqual(view.rows.map((r) => r.label), ['Started', 'Stopped']);
  assert.match(view.rows[1].text, /daily cap of 0 model calls reached/);
});

test('a run stopped after the model answered still shows the badge', async () => {
  const loop = Array.from({ length: 3 }, () => callTools(['get_issue', { key: 'X-1' }]));
  const { agent, queue } = make(scriptedChat(loop), { budget: { maxSteps: 1 } });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  const view = timelineRows(await agent.get(runId), await agent.trace(runId));
  assert.equal(view.status, 'stopped');
  assert.ok(view.rows.map((r) => r.label).includes('Not grounded'));
});

test('no badge when cancelled before the first step or when the first model call failed', async () => {
  const a = make(scriptedChat([say('x')]));
  const r1 = await a.agent.start({ goal: 'g', startedBy: 'u1' });
  await a.agent.cancel(r1.runId, { accountId: 'u1' });
  await drain(a.agent, a.queue);
  const v1 = timelineRows(await a.agent.get(r1.runId), await a.agent.trace(r1.runId));
  assert.equal(v1.status, 'cancelled');
  assert.ok(!v1.rows.some((r) => r.label === 'Not grounded'));

  const b = make(async () => { throw new Error('model down'); });
  const r2 = await b.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(b.agent, b.queue);
  const v2 = timelineRows(await b.agent.get(r2.runId), await b.agent.trace(r2.runId));
  assert.equal(v2.status, 'failed');
  assert.ok(!v2.rows.some((r) => r.label === 'Not grounded'));
});

test('an old finished event without modelCalls keeps the badge', () => {
  const old = [{ kind: 'finished', status: 'stopped', reason: 'budget', answer: { summary: 'Partial', claims: [], dropped: [], grounded: false }, at: 't' }];
  assert.ok(timelineRows({ status: 'stopped', calls: [] }, old).rows.some((r) => r.label === 'Not grounded'));
});
