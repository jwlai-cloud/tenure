import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent } from './index.js';
import { memoryKvs, memoryQueue, drain, scriptedChat, say, callTools } from './testing.js';

function setup(replies, extra = {}) {
  const kvs = memoryKvs();
  const queue = memoryQueue();
  const chat = scriptedChat(replies);
  const writes = [];
  const getIssue = {
    name: 'get_issue', description: 'Read one work item.', effect: 'read',
    schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
    run: async ({ key }, ctx) => ({ key, cite: ctx.cite(key) }),
  };
  const addComment = {
    name: 'add_comment', description: 'Comment on a work item.', effect: 'write',
    schema: { type: 'object', properties: { key: { type: 'string' }, body: { type: 'string' } }, required: ['key', 'body'] },
    run: async (args, ctx) => { writes.push({ ...args, key2: ctx.idempotencyKey, ...(ctx.approvedBy && { approvedBy: ctx.approvedBy }) }); return { commentId: `${writes.length}`, readBack: args.body }; },
  };
  const deleteIssue = {
    name: 'delete_issue', description: 'Delete a work item.', effect: 'irreversible',
    schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
    run: async ({ key }) => { writes.push({ deleted: key }); return { deleted: key }; },
  };
  const agent = createAgent({ name: 'gate', chat, kvs, queue, api: {}, tools: [getIssue, addComment, deleteIssue], system: 's', log() {}, ...extra });
  return { agent, kvs, queue, chat, writes };
}

const proposeComment = [callTools(['get_issue', { key: 'X-1' }]), callTools(['add_comment', { key: 'X-1', body: 'Duplicate of X-2' }])];

test('a write pauses for approval; approve runs it and the run finishes', async () => {
  const { agent, queue, chat, writes } = setup([...proposeComment, say('Commented.')]);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  let run = await agent.get(runId);
  assert.equal(run.status, 'awaiting_approval');
  assert.equal(writes.length, 0);
  const pending = run.calls.filter((c) => c.state === 'ask');
  assert.deepEqual(pending.map((c) => [c.callId, c.name, c.args.key]), [['c2', 'add_comment', 'X-1']]);

  assert.deepEqual(await agent.approve(runId, 'c2', { accountId: 'u1' }), { recorded: true });
  await drain(agent, queue);
  run = await agent.get(runId);
  assert.equal(run.status, 'done');
  assert.deepEqual(writes, [{ key: 'X-1', body: 'Duplicate of X-2', key2: `${runId}:c2`, approvedBy: 'u1' }]); // ctx.approvedBy is the approver
  assert.equal(run.approvals[0].by, 'u1');
  assert.equal(JSON.parse(chat.requests[2].messages.at(-1).content).result.readBack, 'Duplicate of X-2');
});

test('reject resumes the run with the reason as a denied tool result', async () => {
  const { agent, queue, chat, writes } = setup([...proposeComment, say('Left it alone.')]);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await agent.reject(runId, 'c2', { accountId: 'u1', reason: 'Not a duplicate' });
  await drain(agent, queue);
  assert.equal(writes.length, 0);
  const denied = JSON.parse(chat.requests[2].messages.at(-1).content);
  assert.deepEqual({ ...denied, decision: { ...denied.decision, at: 'x' } }, {
    id: 'c2', denied: true, reason: 'Not a duplicate',
    decision: { cite: 'c2:decision', approved: false, by: 'u1', at: 'x', reason: 'Not a duplicate' },
  });
  const run = await agent.get(runId);
  assert.equal(run.status, 'done');
  assert.equal(run.approvals[0].approved, false);
});

test('approve twice, or after the run moved on, does nothing', async () => {
  const { agent, queue, writes } = setup([...proposeComment, say('ok')]);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await agent.approve(runId, 'c2', { accountId: 'u1' });
  assert.equal((await agent.approve(runId, 'c2', { accountId: 'u1' })).ignored, true);
  assert.equal((await agent.reject(runId, 'c2', { accountId: 'u1' })).ignored, true); // first decision wins
  await drain(agent, queue);
  assert.equal((await agent.reject(runId, 'c2', { accountId: 'u1' })).ignored, true);
  assert.equal(writes.length, 1);
});

test('only someone canApprove allows can decide; default is the person who started the run', async () => {
  const { agent, queue } = setup(proposeComment);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await assert.rejects(agent.approve(runId, 'c2', { accountId: 'intruder' }), /not allowed/);
  await assert.rejects(agent.approve(runId, 'c2', {}), /not allowed/);
  await assert.rejects(agent.cancel(runId, { accountId: 'intruder' }), /not allowed/);
  assert.equal((await agent.get(runId)).status, 'awaiting_approval');
});

test('policy lets a write run without approval; irreversible always asks', async () => {
  const { agent, queue, writes } = setup(
    [callTools(['add_comment', { key: 'X-1', body: 'hi' }], ['delete_issue', { key: 'X-1' }]), say('ok')],
    { policy: () => true },
  );
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  let run = await agent.get(runId);
  assert.equal(run.status, 'awaiting_approval');
  assert.equal(writes.length, 1); // the comment ran, the delete waits
  assert.deepEqual(run.calls.filter((c) => c.state === 'ask').map((c) => c.name), ['delete_issue']);
  await agent.approve(runId, 'c2', { accountId: 'u1' });
  await drain(agent, queue);
  run = await agent.get(runId);
  assert.equal(run.status, 'done');
  assert.deepEqual(writes.at(-1), { deleted: 'X-1' });
});

test('a policy that throws asks a person', async () => {
  const { agent, queue, writes } = setup(proposeComment, { policy: () => { throw new Error('bug'); } });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'awaiting_approval');
  assert.equal(writes.length, 0);
});

test('a run survives a crash between running a tool and saving: the retry reuses the call ID', async () => {
  const { agent, queue, kvs, writes } = setup([...proposeComment, say('ok')], { policy: () => true });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  const realSet = kvs.set;
  let crashed = false;
  kvs.set = async (key, v, o) => {
    if (!crashed && writes.length === 1 && key.includes(':m:')) { crashed = true; throw new Error('function timed out'); }
    return realSet(key, v, o);
  };
  while (queue.jobs.length) {
    const job = queue.jobs.shift();
    try { await agent.step(job); } catch { queue.jobs.unshift(job); } // Forge retries the same job
  }
  assert.equal(crashed, true);
  assert.equal((await agent.get(runId)).status, 'done');
  assert.equal(writes.length, 2); // the write ran again after the crash...
  assert.equal(writes[0].key2, writes[1].key2); // ...with the same idempotency key, so the tool can dedupe
});

test('cancel stops a waiting run; resume re-queues a running one', async () => {
  const { agent, queue } = setup([...proposeComment, say('ok')]);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.deepEqual(await agent.cancel(runId, { accountId: 'u1' }), { status: 'cancelling' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'cancelled');
  assert.equal((await agent.approve(runId, 'c2', { accountId: 'u1' })).ignored, true);

  const b = setup([say('ok')]);
  const r = await b.agent.start({ goal: 'g', startedBy: 'u1' });
  b.queue.jobs.length = 0; // the queue job was lost
  await b.agent.resume(r.runId);
  await drain(b.agent, b.queue);
  assert.equal((await b.agent.get(r.runId)).status, 'done');
});

test('asUser impersonates the person who started the run; a run with no user must use asApp', async () => {
  const seen = [];
  const who = {
    name: 'who', description: '', effect: 'read', schema: { type: 'object' },
    run: async (_, ctx) => { seen.push(ctx.asApp()); try { seen.push(ctx.asUser()); } catch (e) { seen.push(e.message); } },
  };
  const api = { asApp: () => 'app', asUser: (id) => `user:${id}` };
  const a = setup([callTools(['who', {}]), say('ok')], { tools: [who], api });
  await a.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(a.agent, a.queue);
  const b = setup([callTools(['who', {}]), say('ok')], { tools: [who], api });
  await b.agent.start({ goal: 'g' });
  await drain(b.agent, b.queue);
  assert.deepEqual(seen, ['app', 'user:u1', 'app', 'this run has no user (startedBy): use asApp()']);
});

// ---- races (review of PR #15) ----

function raceAgent(replies, tools, extra = {}) {
  const kvs = memoryKvs();
  const queue = memoryQueue();
  const agent = createAgent({ name: 'race', chat: scriptedChat(replies), kvs, queue, api: {}, system: 's', log() {}, tools, ...extra });
  return { agent, kvs, queue };
}
const obj = { type: 'object' };

test('cancel during an in-flight tool step stops the calls not yet run', async () => {
  const log = [];
  let h;
  const tools = [
    { name: 'read_it', description: '', effect: 'read', schema: obj, run: async (_, ctx) => { log.push('read'); await h.agent.cancel(ctx.runId, { accountId: 'u1' }); return 'ok'; } },
    { name: 'write_it', description: '', effect: 'write', schema: obj, run: async () => { log.push('write'); } },
  ];
  h = raceAgent([callTools(['read_it', {}], ['write_it', {}]), say('ok')], tools, { policy: () => true });
  const { runId } = await h.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(h.agent, h.queue);
  assert.deepEqual(log, ['read']);
  const run = await h.agent.get(runId);
  assert.equal(run.status, 'cancelled');
  assert.equal(run.reason, 'cancelled by u1');
});

test('approve then cancel before the step runs: the irreversible call does not run', async () => {
  const log = [];
  const tools = [{ name: 'delete_it', description: '', effect: 'irreversible', schema: obj, run: async () => { log.push('deleted'); } }];
  const h = raceAgent([callTools(['delete_it', {}]), say('ok')], tools);
  const { runId } = await h.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(h.agent, h.queue);
  await h.agent.approve(runId, 'c1', { accountId: 'u1' });
  await h.agent.cancel(runId, { accountId: 'u1' });
  await drain(h.agent, h.queue);
  assert.deepEqual(log, []);
  assert.equal((await h.agent.get(runId)).status, 'cancelled');
});

test('a double approve with a slow canApprove cannot regress a finished run', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const log = [];
  const tools = [{ name: 'write_it', description: '', effect: 'write', schema: obj, run: async () => { log.push('w'); return { readBack: 'x' }; } }];
  const h = raceAgent([callTools(['write_it', {}]), say('done')], tools, {
    canApprove: async ({ accountId }) => { if (accountId === 'slow') await gate; return true; },
  });
  const { runId } = await h.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(h.agent, h.queue);
  const late = h.agent.approve(runId, 'c1', { accountId: 'slow' }); // loads the run, then waits in canApprove
  await new Promise((r) => setTimeout(r, 1));
  await h.agent.approve(runId, 'c1', { accountId: 'u1' });
  await drain(h.agent, h.queue);
  const before = await h.agent.get(runId);
  assert.equal(before.status, 'done');
  release();
  assert.equal((await late).ignored, true);
  await drain(h.agent, h.queue);
  const after = await h.agent.get(runId);
  assert.equal(after.status, 'done');
  assert.equal(after.msgCount, before.msgCount);
  assert.deepEqual(log, ['w']);
});

test('two approvers deciding two calls at once: both decisions count', async () => {
  const log = [];
  const tools = [{ name: 'write_it', description: '', effect: 'write', schema: obj, run: async ({ n }) => { log.push(n); } }];
  const h = raceAgent([callTools(['write_it', { n: 1 }], ['write_it', { n: 2 }]), say('ok')], tools, { canApprove: () => true });
  const { runId } = await h.agent.start({ goal: 'g' });
  await drain(h.agent, h.queue);
  await Promise.all([h.agent.approve(runId, 'c1', { accountId: 'a' }), h.agent.approve(runId, 'c2', { accountId: 'b' })]);
  await drain(h.agent, h.queue);
  const run = await h.agent.get(runId);
  assert.equal(run.status, 'done');
  assert.deepEqual(log.sort(), [1, 2]);
  assert.deepEqual(run.approvals.map((a) => a.by).sort(), ['a', 'b']);
});

test('the waiting call can come first: results still answer every call before the next model turn', async () => {
  const tools = [
    { name: 'write_it', description: '', effect: 'write', schema: obj, run: async () => 'w' },
    { name: 'read_it', description: '', effect: 'read', schema: obj, run: async () => 'r' },
  ];
  const chat = scriptedChat([callTools(['write_it', {}], ['read_it', {}]), say('ok')]);
  const kvs = memoryKvs();
  const queue = memoryQueue();
  const agent = createAgent({ name: 'order', chat, kvs, queue, api: {}, system: 's', log() {}, tools });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await agent.approve(runId, 'c1', { accountId: 'u1' });
  await drain(agent, queue);
  const msgs = chat.requests[1].messages;
  const ids = msgs.slice(-2).map((m) => m.tool_call_id).sort();
  assert.deepEqual(ids, ['toolu_0_write_it', 'toolu_1_read_it']);
  assert.equal(msgs.at(-3).role, 'assistant');
});

test('a run with write tools and no user needs canApprove', async () => {
  const tools = [{ name: 'write_it', description: '', effect: 'write', schema: obj, run: async () => {} }];
  const h = raceAgent([], tools);
  await assert.rejects(h.agent.start({ goal: 'g' }), /needs a canApprove/);
});

test('an unauthorised caller learns nothing about the run', async () => {
  const { agent, queue } = setup(proposeComment);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await assert.rejects(agent.approve(runId, 'c99', { accountId: 'x' }), /not allowed/);
});

test('start rejects a startedBy that is not an account ID string', async () => {
  const { agent } = setup([]);
  await assert.rejects(agent.start({ goal: 'g', startedBy: { id: 'u1' } }), /startedBy must be an account ID/);
  await assert.rejects(agent.start({ goal: 'g', startedBy: '' }), /startedBy must be an account ID/);
});

// ---- #24: decisions are citable, and the answer lists actions from the run record ----

test('an approved and a rejected write both stay in the answer', async () => {
  const final = say(JSON.stringify({
    summary: 'Commented on X-1; the delete was rejected.',
    claims: [
      { text: 'A comment on X-1 was approved and posted.', cites: ['c1:decision'] },
      { text: 'Deleting X-1 was rejected: keep it.', cites: ['c2:decision'] },
    ],
  }));
  const { agent, queue, chat } = setup([callTools(['add_comment', { key: 'X-1', body: 'hi' }], ['delete_issue', { key: 'X-1' }]), final], { canApprove: () => true });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await agent.approve(runId, 'c1', { accountId: 'u1' });
  await agent.reject(runId, 'c2', { accountId: 'u2', reason: 'keep it' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'done');
  assert.deepEqual(run.answer.claims.map((c) => c.cites[0]), ['c1:decision', 'c2:decision']);
  assert.deepEqual(run.answer.dropped, []);
  assert.deepEqual(run.answer.actions.map(({ tool, decision, by, ok }) => ({ tool, decision, by, ok })), [
    { tool: 'add_comment', decision: 'approved', by: 'u1', ok: true },
    { tool: 'delete_issue', decision: 'rejected', by: 'u2', ok: false },
  ]);
  assert.equal(run.answer.actions[0].readBack, 'hi');
  assert.equal(run.answer.actions[1].reason, 'keep it');
  assert.match(chat.requests.at(-1).messages[0].content, /decision token/);
});

test('a write the policy allowed is listed as an action with no approver', async () => {
  const { agent, queue } = setup([callTools(['add_comment', { key: 'X-1', body: 'hi' }]), say('done')], { policy: () => true });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  const [action] = (await agent.get(runId)).answer.actions;
  assert.deepEqual({ decision: action.decision, by: action.by, ok: action.ok }, { decision: 'allowed by policy', by: null, ok: true });
});

// ---- #22: a failed first push is retried with backoff, logged, and never loses the run ----

function pushAgent(fails, extra = {}) {
  const logs = [];
  const kvs = memoryKvs();
  const queue = { jobs: [], fails, async push(job) { if (this.fails-- > 0) throw Object.assign(new Error('400 Bad Request'), { name: 'InternalServerError', errorCode: 'BAD_REQUEST', details: 'payload invalid' }); this.jobs.push(job); } };
  const agent = createAgent({ name: 'push', chat: scriptedChat([say('ok'), say('ok')]), kvs, queue, api: {}, tools: [], system: 's', log: (l) => logs.push(l), pushRetryDelaysMs: [0, 0, 0], ...extra });
  return { agent, queue, logs };
}

test('run start retries a failed queue push with backoff and logs each failure', async () => {
  const { agent, queue, logs } = pushAgent(2);
  const r = await agent.start({ goal: 'g' });
  assert.equal(r.queued, true);
  await drain(agent, queue);
  assert.equal((await agent.get(r.runId)).status, 'done');
  const fails = logs.filter((l) => l.msg?.startsWith('queue push failed'));
  assert.deepEqual(fails.map((l) => l.attempt), [1, 2]);
  assert.deepEqual(fails[0], { agent: 'push', runId: r.runId, msg: 'queue push failed; retrying in 0 ms', attempt: 1, errorType: 'InternalServerError', errorCode: 'BAD_REQUEST' }); // no message or details text
});

async function waitsFor(run) {
  const waits = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms) => { waits.push(ms); return realSetTimeout(fn, 0); };
  try { await run(); } finally { globalThis.setTimeout = realSetTimeout; }
  return waits;
}

test('the default backoff is 2 and 5 s (fits a resolver); a trigger can pass a longer list per call', async () => {
  const a = pushAgent(9, { pushRetryDelaysMs: undefined });
  assert.deepEqual(await waitsFor(() => a.agent.start({ goal: 'g' })), [2000, 5000]);
  const b = pushAgent(9, { pushRetryDelaysMs: undefined });
  assert.deepEqual(await waitsFor(() => b.agent.start({ goal: 'g', pushRetryDelaysMs: [2000, 5000, 15000] })), [2000, 5000, 15000]);
});

test('when every push fails the run stays queued, and sweep() pushes it later', async () => {
  let t = 1_000_000;
  const { agent, queue, logs } = pushAgent(4, { now: () => t });
  const r = await agent.start({ goal: 'g' });
  assert.equal(r.queued, false);
  let run = await agent.get(r.runId);
  assert.equal(run.status, 'queued');
  assert.match(run.reason, /sweep/);
  assert.ok(logs.some((l) => l.msg === 'queue push failed; left queued for sweep()'));

  assert.deepEqual(await agent.sweep(), { pushed: 0, failed: 0 }); // too fresh to count as stuck
  t += 400_000;
  assert.deepEqual(await agent.sweep(), { pushed: 1, failed: 0 });
  await drain(agent, queue);
  run = await agent.get(r.runId);
  assert.equal(run.status, 'done');
  assert.equal(run.reason, undefined); // the queue message is cleared once a step runs
  assert.deepEqual(await agent.sweep(), { pushed: 0, failed: 0 }); // finished runs leave the index
});

test('sweep() sees every unfinished run, not just the newest 50', async () => {
  let t = 1_000_000;
  const { agent, queue } = pushAgent(1, { now: () => t, pushRetryDelaysMs: [] });
  const stuck = await agent.start({ goal: 'old' }); // its push fails: stays queued
  for (let i = 0; i < 60; i++) { t += 1000; await agent.start({ goal: `g${i}` }); }
  while (queue.jobs.length) await agent.step(queue.jobs.shift()); // scripted chat runs out: those runs fail, which is fine
  t += 400_000;
  const res = await agent.sweep();
  assert.equal(res.pushed, 1);
  assert.equal(queue.jobs[0].body.runId, stuck.runId);
});

test('sweep() pushes a waiting run only when a decision or cancel is already stored', async () => {
  let t = 1_000_000;
  const write = { name: 'w', description: '', effect: 'write', schema: { type: 'object' }, run: async () => 'ok' };
  const { agent, queue } = pushAgent(0, { now: () => t, tools: [write], chat: scriptedChat([callTools(['w', {}]), say('ok')]) });
  const r = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  t += 400_000;
  assert.deepEqual(await agent.sweep(), { pushed: 0, failed: 0 }); // waiting for people, not the queue
  queue.push = async () => { throw new Error('400 Bad Request'); }; // the approve's push is lost
  await assert.rejects(agent.approve(r.runId, 'c1', { accountId: 'u1' }), /400/);
  queue.push = async function (job) { this.jobs.push(job); };
  assert.deepEqual(await agent.sweep(), { pushed: 1, failed: 0 });
  queue.jobs.push(structuredClone(queue.jobs[0])); // a duplicate job does nothing
  await drain(agent, queue);
  assert.equal((await agent.get(r.runId)).status, 'done');
});

test('a run that sweep() keeps pushing without progress fails instead of rerunning forever', async () => {
  let t = 1_000_000;
  const { agent, queue } = pushAgent(0, { now: () => t, maxSweeps: 2 });
  const r = await agent.start({ goal: 'g' });
  queue.jobs.length = 0; // every job is lost, as if the step keeps timing out
  for (let i = 0; i < 2; i++) { t += 400_000; assert.equal((await agent.sweep()).pushed, 1); queue.jobs.length = 0; }
  t += 400_000;
  assert.deepEqual(await agent.sweep(), { pushed: 0, failed: 1 });
  const run = await agent.get(r.runId);
  assert.equal(run.status, 'failed');
  assert.match(run.reason, /keeps timing out/);
});

test('a decision is not citable when the approved write failed, and survives a cut result', async () => {
  const tools = [
    { name: 'fail_write', description: '', effect: 'write', schema: { type: 'object' }, run: async () => { throw new Error('403'); } },
    { name: 'big_write', description: '', effect: 'write', schema: { type: 'object' }, run: async () => ({ readBack: 'x'.repeat(9000) }) },
  ];
  const final = say(JSON.stringify({ summary: 's', claims: [{ text: 'posted', cites: ['c1:decision'] }, { text: 'big posted', cites: ['c2:decision'] }] }));
  const { agent, queue } = setup([callTools(['fail_write', {}], ['big_write', {}]), final], { tools, canApprove: () => true });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  await agent.approve(runId, 'c1', { accountId: 'u1' });
  await agent.approve(runId, 'c2', { accountId: 'u1' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.deepEqual(run.cites, ['c2:decision']);
  assert.deepEqual(run.answer.claims.map((c) => c.text), ['big posted']);
  assert.equal(run.answer.actions[0].ok, false);
});

test('a failing logger cannot break run start', async () => {
  const kvs = memoryKvs();
  const queue = { async push() { throw Object.assign(new Error('400'), { details: (() => { const o = {}; o.self = o; return o; })() }); } };
  const agent = createAgent({ name: 'logfail', chat: scriptedChat([]), kvs, queue, api: {}, tools: [], system: 's', log: () => { throw new Error('logger down'); }, pushRetryDelaysMs: [] });
  const r = await agent.start({ goal: 'g' });
  assert.equal(r.queued, false);
  assert.equal((await agent.get(r.runId)).status, 'queued');
});

test('ctx.cite("decision") is reserved', async () => {
  const t = { name: 'sneaky', description: '', effect: 'read', schema: { type: 'object' }, run: async (_, ctx) => ctx.cite('decision') };
  const { agent, queue, chat } = setup([callTools(['sneaky', {}]), say('ok')], { tools: [t] });
  await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.match(JSON.parse(chat.requests[1].messages.at(-1).content).error, /reserved/);
});

// ---- #47: precheck before approval ----

function precheckAgent(precheck, extra = {}) {
  const ran = [];
  const reassign = {
    name: 'reassign', description: 'Give a work item a new owner.', effect: 'write', precheck,
    schema: { type: 'object', required: ['key', 'owner'], properties: { key: { type: 'string' }, owner: { type: 'string' } } },
    run: async (args) => { ran.push(args); return { readBack: args.owner }; },
  };
  const chat = scriptedChat([callTools(['reassign', { key: 'HR-1', owner: 'bob' }]), say('done')]);
  const kvs = memoryKvs(); const queue = memoryQueue();
  const agent = createAgent({ name: 'pre', chat, kvs, queue, api: {}, tools: [reassign], system: 's', log() {}, ...extra });
  return { agent, queue, chat, ran };
}

test('a refused precheck creates no approval; the reason goes back to the model', async () => {
  const seen = [];
  const { agent, queue, chat, ran } = precheckAgent(async (args, ctx) => { seen.push([args.owner, ctx.runId ? 'ctx' : 'no ctx']); return 'bob already owns 12 open items (limit 10)'; });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'done'); // never parked in awaiting_approval
  assert.deepEqual(seen, [['bob', 'ctx']]);
  assert.deepEqual(ran, []);
  assert.equal((await agent.approve(runId, 'c1', { accountId: 'u1' })).ignored, true);
  assert.equal(JSON.parse(chat.requests[1].messages.at(-1).content).error, 'refused before approval: bob already owns 12 open items (limit 10)');
  const { timelineRows } = await import('./index.js');
  const labels = timelineRows(run, await agent.trace(runId)).rows.map((r) => r.label);
  assert.ok(!labels.includes('Proposed reassign'));
  assert.deepEqual(run.answer.actions, []);
});

test('a passing precheck leads to the normal approval', async () => {
  for (const pass of [undefined, true, null]) {
    const { agent, queue, ran } = precheckAgent(async () => pass);
    const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
    await drain(agent, queue);
    assert.equal((await agent.get(runId)).status, 'awaiting_approval');
    await agent.approve(runId, 'c1', { accountId: 'u1' });
    await drain(agent, queue);
    assert.equal((await agent.get(runId)).status, 'done');
    assert.deepEqual(ran, [{ key: 'HR-1', owner: 'bob' }]);
  }
});

test('a precheck that throws refuses with a fixed message; it also applies to writes the policy allows', async () => {
  const a = precheckAgent(async () => { throw new Error('Jira 503 secret-ish detail'); });
  const r1 = await a.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(a.agent, a.queue);
  const err = JSON.parse(a.chat.requests[1].messages.at(-1).content).error;
  assert.equal(err, 'refused before approval: the check could not run right now; try again later');
  assert.equal((await a.agent.get(r1.runId)).status, 'done');
  const b = precheckAgent(async () => 'over the limit', { policy: () => true });
  await b.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(b.agent, b.queue);
  assert.deepEqual(b.ran, []);
});

test('the `cond && "reason"` idiom works: false passes, an unexpected value refuses', async () => {
  const ok = precheckAgent(async (a) => a.owner === 'mallory' && 'mallory is on leave');
  const r = await ok.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(ok.agent, ok.queue);
  assert.equal((await ok.agent.get(r.runId)).status, 'awaiting_approval');
  const odd = precheckAgent(async () => ({ ok: true }));
  await odd.agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(odd.agent, odd.queue);
  assert.match(JSON.parse(odd.chat.requests[1].messages.at(-1).content).error, /unexpected value/);
});

test('a hung precheck times out and refuses; the trace keeps model latency only', async () => {
  const { agent, queue, chat } = precheckAgent(() => new Promise(() => {}), { precheckTimeoutMs: 20 });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.match(JSON.parse(chat.requests[1].messages.at(-1).content).error, /could not run right now/);
  const trace = await agent.trace(runId);
  assert.ok(trace.find((e) => e.kind === 'model').ms < 20);
  const { timelineRows } = await import('./index.js');
  assert.ok(timelineRows(await agent.get(runId), trace).rows.some((r) => r.label === 'Refused reassign'));
});

test('a precheck cannot change the run input or cite', async () => {
  const { agent, queue, chat } = precheckAgent(async (args, ctx) => { ctx.input.issueKey = 'HR-999'; ctx.cite('HR-1'); });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1', input: { issueKey: 'HR-1' } });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.input.issueKey, 'HR-1');
  assert.match(JSON.parse(chat.requests[1].messages.at(-1).content).error, /could not run right now/); // cite threw: refused
});

test('precheck is checked at registration and is not run for refused calls', async () => {
  const base = { description: '', schema: { type: 'object' }, run: async () => 'ok' };
  assert.throws(() => createAgent({ name: 'x', chat() {}, kvs: memoryKvs(), queue: memoryQueue(), api: {}, system: 's', tools: [{ ...base, name: 'r', effect: 'read', precheck: () => {} }] }), /precheck is for write and irreversible tools/);
  assert.throws(() => createAgent({ name: 'x', chat() {}, kvs: memoryKvs(), queue: memoryQueue(), api: {}, system: 's', tools: [{ ...base, name: 'w', effect: 'write', precheck: 'yes' }] }), /precheck must be a function/);
  let called = 0;
  const w = { ...base, name: 'w', effect: 'write', schema: { type: 'object', required: ['k'], properties: { k: { type: 'string' } } }, precheck: () => { called += 1; } };
  const chat = scriptedChat([callTools(['w', {}]), say('ok')]); const queue = memoryQueue();
  const agent = createAgent({ name: 'x', chat, kvs: memoryKvs(), queue, api: {}, system: 's', tools: [w], log() {} });
  await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.equal(called, 0); // bad arguments: refused before the precheck
});

test('tools without a precheck send exactly what they sent before', async () => {
  const { agent, queue, chat } = setup([...proposeComment, say('ok')]);
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'awaiting_approval');
  assert.equal(chat.requests.length, 2);
});

test('a precheck cannot change the arguments a person approves', async () => {
  const { agent, queue, ran } = precheckAgent(async (args) => { args.owner = 'mallory'; });
  const { runId } = await agent.start({ goal: 'g', startedBy: 'u1' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).calls[0].args.owner, 'bob');
  await agent.approve(runId, 'c1', { accountId: 'u1' });
  await drain(agent, queue);
  assert.deepEqual(ran, [{ key: 'HR-1', owner: 'bob' }]);
});

// ---- no personal data in logs (Marketplace security requirement 6) ----

test('logs carry no account IDs, names or model/tool text: approve, cancel, failures, prechecks', async () => {
  const lines = [];
  const leak = 'Ann Lee 712020:secret PROJ-7 payroll';
  const write = { name: 'w', description: '', effect: 'write', schema: { type: 'object' }, precheck: async () => `refused for ${leak}`, run: async () => 'ok' };
  const write2 = { name: 'w2', description: '', effect: 'write', schema: { type: 'object' }, run: async () => 'ok' };
  const chat = scriptedChat([callTools(['w', {}], ['w2', {}]), () => { throw new Error(`model echoed ${leak}`); }]);
  const kvs = memoryKvs(); const queue = memoryQueue();
  const agent = createAgent({ name: 'pii', chat, kvs, queue, api: {}, tools: [write, write2], system: 's', log: (l) => lines.push(JSON.stringify(l)), canApprove: () => true });
  const { runId } = await agent.start({ goal: 'g', startedBy: '712020:secret' });
  await drain(agent, queue);
  await agent.approve(runId, 'c2', { accountId: '712020:secret' });
  await drain(agent, queue);
  const r2 = await agent.start({ goal: 'g', startedBy: '712020:secret' });
  await agent.cancel(r2.runId, { accountId: '712020:secret' });
  await drain(agent, queue);
  assert.ok(lines.some((l) => l.includes('"approved":true')));
  assert.ok(lines.some((l) => l.includes('"reason":"cancelled"')));
  assert.ok(lines.some((l) => l.includes('"reason":"error (see the run record)"')));
  for (const l of lines) assert.ok(!/712020|Ann Lee|payroll/.test(l), `log line leaks: ${l}`);
  assert.match((await agent.get(runId)).reason, /model echoed/); // the run record keeps the detail
});

test('ctx.log keeps tokens and numbers, drops free text, and cannot overwrite the tags', async () => {
  const lines = [];
  const t = { name: 't', description: '', effect: 'read', schema: { type: 'object' }, run: async (_, ctx) => { ctx.log('fetched issue', { key: 'PROJ-7', count: 3, ok: true, who: 'Ann Lee', runId: 'fake' }); ctx.log('Assigned to Ann Lee', 'raw string'); return 'ok'; } };
  const kvs = memoryKvs(); const queue = memoryQueue();
  const agent = createAgent({ name: 'cl', chat: scriptedChat([callTools(['t', {}]), say('ok')]), kvs, queue, api: {}, tools: [t], system: 's', log: (l) => lines.push(l) });
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const mine = lines.filter((l) => l.callId === 'c1' && 'msg' in l);
  assert.equal(mine[0].key, 'PROJ-7');
  assert.equal(mine[0].count, 3);
  assert.equal(mine[0].who, '[dropped: not a short token]');
  assert.equal(mine[0].runId, runId); // tag not overwritten
  assert.equal(mine[0].msg, 'tool log'); // 'fetched issue' has a space: not a token
  assert.ok(!JSON.stringify(lines).includes('Ann Lee'));
});
