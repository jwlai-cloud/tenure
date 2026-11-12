import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgent, defineTools, checkArgs, costUsd } from './index.js';
import { memoryKvs, memoryQueue, drain, scriptedChat, say, callTools } from './testing.js';

const searchIssues = {
  name: 'search_issues', description: 'Search work items.', effect: 'read',
  schema: { type: 'object', properties: { jql: { type: 'string' } }, required: ['jql'], additionalProperties: false },
  run: async ({ jql }, ctx) => [{ key: 'X-1', cite: ctx.cite('X-1'), jql }],
};
const getIssue = {
  name: 'get_issue', description: 'Read one work item.', effect: 'read',
  schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  run: async ({ key }, ctx) => ({ key, summary: 'Login fails', cite: ctx.cite(key) }),
};

function setup(replies, extra = {}) {
  const kvs = memoryKvs();
  const queue = memoryQueue();
  const chat = scriptedChat(replies);
  const logs = [];
  const agent = createAgent({ name: 'test-agent', chat, kvs, queue, api: {}, tools: [searchIssues, getIssue], system: 'sys', log: (l) => logs.push(l), ...extra });
  return { agent, kvs, queue, chat, logs };
}

test('3-step run: search, read, answer', async () => {
  const { agent, queue, chat, logs } = setup([
    callTools(['search_issues', { jql: 'project = X' }]),
    callTools(['get_issue', { key: 'X-1' }]),
    say('X-1 is a login bug.'),
  ]);
  const { runId } = await agent.start({ goal: 'Triage X' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'done');
  assert.equal(run.answer.summary, 'X-1 is a login bug.');
  assert.equal(run.modelCalls, 3);
  assert.deepEqual(run.cites, ['c1:X-1', 'c2:X-1']);
  assert.deepEqual(run.usage, { in: 300, out: 60 });
  assert.equal(run.costUsd, costUsd('claude-sonnet-5', { in: 300, out: 60 }));
  // The model saw the tool result, tagged with our short call ID.
  const last = chat.requests[2].messages.at(-1);
  assert.equal(last.role, 'tool');
  assert.equal(last.tool_call_id, 'toolu_0_get_issue');
  assert.equal(JSON.parse(last.content).id, 'c2');
  assert.equal(chat.requests[0].tools.length, 2);
  assert.equal(logs.filter((l) => l.tokensIn).length, 3);
});

test('bad tool call goes back to the model as an error, run continues', async () => {
  let ran = 0;
  const { agent, queue, chat } = setup([callTools(['get_issue', { key: 7 }]), say('Could not read it.')], {
    tools: [{ ...getIssue, run: async () => { ran += 1; } }],
  });
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal(ran, 0);
  const err = JSON.parse(chat.requests[1].messages.at(-1).content);
  assert.match(err.error, /invalid arguments: args.key: expected string/);
  assert.equal((await agent.get(runId)).status, 'done');
});

test('unknown tool goes back to the model as an error', async () => {
  const { agent, queue, chat } = setup([callTools(['delete_everything', {}]), say('ok')]);
  await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.match(JSON.parse(chat.requests[1].messages.at(-1).content).error, /unknown tool "delete_everything". Tools: search_issues, get_issue/);
});

test('a tool that throws reports its error and the run continues', async () => {
  const { agent, queue, chat } = setup([callTools(['get_issue', { key: 'X-9' }]), say('Not found.')], {
    tools: [{ ...getIssue, run: async () => { throw new Error('404'); } }],
  });
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal(JSON.parse(chat.requests[1].messages.at(-1).content).error, '404');
  assert.equal((await agent.get(runId)).status, 'done');
});

test('step budget stops the run with a partial answer', async () => {
  const loop = Array.from({ length: 5 }, () => callTools(['get_issue', { key: 'X-1' }]));
  const { agent, queue } = setup(loop, { budget: { maxSteps: 2 } });
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'stopped');
  assert.match(run.reason, /step budget of 2/);
  assert.match(run.answer.summary, /^Partial/);
});

test('model failure fails the run with a reason', async () => {
  const { agent, queue } = setup([() => { throw new Error('model down'); }]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'failed');
  assert.equal(run.reason, 'model down');
});

test('duplicate and stale queue jobs are ignored', async () => {
  const { agent, queue, chat } = setup([callTools(['get_issue', { key: 'X-1' }]), say('done')]);
  await agent.start({ goal: 'g' });
  queue.jobs.push(structuredClone(queue.jobs[0])); // Forge delivered the first job twice
  await drain(agent, queue);
  assert.equal(chat.requests.length, 2);
});

test('list returns newest runs first', async () => {
  let t = 1_000;
  const { agent } = setup([], { now: () => (t += 1000) });
  const a = await agent.start({ goal: 'first' });
  const b = await agent.start({ goal: 'second' });
  assert.deepEqual((await agent.list()).map((r) => r.id), [b.runId, a.runId]);
});

test('defineTools rejects bad definitions', () => {
  const ok = { name: 'x', description: '', effect: 'read', schema: { type: 'object' }, run() {} };
  assert.throws(() => defineTools([{ ...ok, name: 'Bad-Name' }]), /bad tool name/);
  assert.throws(() => defineTools([{ ...ok, effect: 'maybe' }]), /effect/);
  assert.throws(() => defineTools([ok, ok]), /duplicate/);
  assert.throws(() => defineTools([{ ...ok, schema: { type: 'string' } }]), /object schema/);
});

test('checkArgs: JSON schema subset', () => {
  const [t] = defineTools([{ name: 't', description: '', effect: 'read', run() {}, schema: {
    type: 'object', additionalProperties: false, required: ['a'],
    properties: { a: { type: 'string', enum: ['x', 'y'] }, n: { type: 'integer' }, tags: { type: 'array', items: { type: 'string' } } },
  } }]).values();
  assert.equal(checkArgs(t, { a: 'x', n: 2, tags: ['q'] }).ok, true);
  assert.match(checkArgs(t, {}).error, /args.a: required/);
  assert.match(checkArgs(t, { a: "z" }).error, /one of "x", "y"/);
  assert.match(checkArgs(t, { a: 'x', n: 1.5 }).error, /args.n: expected integer/);
  assert.match(checkArgs(t, { a: 'x', tags: [1] }).error, /args.tags\[0\]/);
  assert.match(checkArgs(t, { a: 'x', extra: 1 }).error, /args.extra: not allowed/);
});

test('checkArgs: zod-like schema', () => {
  const fake = {
    _zod: {},
    safeParse: (v) => (typeof v.key === 'string' ? { success: true, data: { key: v.key.toUpperCase() } } : { success: false, error: { issues: [{ path: ['key'], message: 'Expected string' }] } }),
    toJSONSchema: () => ({ $schema: 'x', type: 'object', properties: { key: { type: 'string' } } }),
  };
  const [t] = defineTools([{ name: 't', description: '', effect: 'read', run() {}, schema: fake }]).values();
  assert.equal(t.parameters.$schema, undefined);
  assert.deepEqual(checkArgs(t, { key: 'x-1' }), { ok: true, value: { key: 'X-1' } });
  assert.equal(checkArgs(t, { key: 1 }).error, 'args.key: Expected string');
});

test('tool results over 8 KB are cut', async () => {
  const { agent, queue, chat } = setup([callTools(['get_issue', { key: 'X-1' }]), say('ok')], {
    tools: [{ ...getIssue, run: async () => 'x'.repeat(20_000) }],
  });
  await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const content = chat.requests[1].messages.at(-1).content;
  assert.ok(content.length < 8100);
  assert.match(content, /cut at 8000 chars/);
});

// ---- review findings (PR #14) ----

const validOrder = (messages) => {
  // Every assistant turn with tool_calls is followed by exactly one tool message per call, before the next assistant turn.
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.tool_calls) continue;
    const ids = messages.slice(i + 1, i + 1 + m.tool_calls.length).map((t) => t.role === 'tool' && t.tool_call_id);
    assert.deepEqual(ids, m.tool_calls.map((c) => c.id), `bad order after message ${i}`);
  }
};

test('a save that fails between the two KVS writes leaves a consistent run for the retry', async () => {
  const { agent, queue, kvs, chat } = setup([callTools(['get_issue', { key: 'X-1' }]), callTools(['get_issue', { key: 'X-1' }]), say('ok')]);
  const { runId } = await agent.start({ goal: 'g' });
  const realSet = kvs.set;
  let fail = 1;
  kvs.set = async (k, v, o) => {
    if (fail && k.includes(':r:') && v.step === 1) { fail = 0; throw new Error('kvs timeout'); } // messages written, run not
    return realSet(k, v, o);
  };
  while (queue.jobs.length) {
    const job = queue.jobs.shift();
    try { await agent.step(job); } catch { queue.jobs.unshift(job); }
  }
  assert.equal((await agent.get(runId)).status, 'done');
  chat.requests.forEach((r) => validOrder(r.messages.slice(1)));
});

test('two copies of one job running at once: the tool runs once', async () => {
  let runs = 0;
  const slow = { ...getIssue, run: async () => { runs += 1; await new Promise((r) => setTimeout(r, 5)); return 'ok'; } };
  const { agent, queue } = setup([callTools(['get_issue', { key: 'X-1' }]), say('ok')], { tools: [slow] });
  const { runId } = await agent.start({ goal: 'g' });
  await agent.step(queue.jobs.shift()); // model step
  const job = queue.jobs.shift();
  await Promise.all([agent.step(job), agent.step(structuredClone(job))]);
  assert.equal(runs, 1);
  assert.equal(queue.jobs.length, 1);
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'done');
});

test('more than 8 calls in one turn: the extra calls are errors', async () => {
  const calls = Array.from({ length: 10 }, (_, i) => ['get_issue', { key: `X-${i}` }]);
  const { agent, queue, chat } = setup([callTools(...calls), say('ok')]);
  await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const results = chat.requests[1].messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
  assert.equal(results.length, 10);
  assert.match(results[9].error, /at most 8 tool calls/);
  validOrder(chat.requests[1].messages.slice(1));
});

test('history over the size limit stops the run with a partial answer', async () => {
  const big = { ...getIssue, run: async () => 'x'.repeat(7_900) };
  const turns = Array.from({ length: 6 }, () => callTools(...Array.from({ length: 8 }, () => ['get_issue', { key: 'X-1' }])));
  const { agent, queue } = setup(turns, { tools: [big] });
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'stopped');
  assert.equal(run.reason, 'run history too large');
});

test('a rate-limited model call is retried later, then the run continues', async () => {
  const { agent, queue } = setup([() => { throw Object.assign(new Error('429'), { status: 429 }); }, say('ok')]);
  const { runId } = await agent.start({ goal: 'g' });
  await agent.step(queue.jobs.shift());
  assert.equal(queue.jobs[0].delayInSeconds, 30);
  assert.equal((await agent.get(runId)).status, 'running');
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'done');
});

test('an answer cut at the token limit is stopped, not done', async () => {
  const cut = say('The answer is');
  cut.choices[0].finish_reason = 'max_tokens';
  const { agent, queue } = setup([cut]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const run = await agent.get(runId);
  assert.equal(run.status, 'stopped');
  assert.match(run.reason, /token limit/);
});

test('a tool that worked but returned an unencodable result still counts as a success', async () => {
  const circ = { ...getIssue, run: async () => { const o = {}; o.self = o; return o; } };
  const { agent, queue, chat } = setup([callTools(['get_issue', { key: 'X-1' }]), say('ok')], { tools: [circ] });
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.match(JSON.parse(chat.requests[1].messages.at(-1).content).result, /could not be encoded: .*circular/i);
  assert.equal((await agent.get(runId)).status, 'done');
});

test('checkArgs: inherited keys do not pass additionalProperties or required', () => {
  const [t] = defineTools([{ name: 't', description: '', effect: 'read', run() {}, schema: {
    type: 'object', additionalProperties: false, required: ['toString'], properties: { k: { type: 'string' } },
  } }]).values();
  assert.match(checkArgs(t, { k: 'a', constructor: 5 }).error, /constructor: not allowed/);
  assert.match(checkArgs(t, { k: 'a' }).error, /toString: required/);
  assert.match(checkArgs(t, JSON.parse('{"k":"a","__proto__":{"x":1}}')).error, /__proto__: not allowed/);
});

test('an assistant turn with only tool calls carries no empty text (Forge rejects it)', async () => {
  const { agent, queue, chat } = setup([callTools(['get_issue', { key: 'X-1' }]), say('ok')]);
  await agent.start({ goal: 'g' });
  await drain(agent, queue);
  const turn = chat.requests[1].messages.find((m) => m.role === 'assistant');
  assert.deepEqual(turn.content, []);
});

// ---- #28: refused calls must not poison the history ----

test('bad or missing tool-call arguments are stored as a JSON object string, and the next model call works', async () => {
  const odd = (args) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', index: 0, function: { name: 'get_issue', ...(args !== undefined && { arguments: args }) } }] } }], usage: {} });
  for (const bad of ['', '{"key": "X-1"', '[1,2]', 7, null, undefined, '"X-1"']) {
    const { agent, queue, chat } = setup([odd(bad), say('done')]);
    const { runId } = await agent.start({ goal: 'g' });
    await drain(agent, queue);
    const run = await agent.get(runId);
    assert.equal(run.status, 'done', `arguments ${JSON.stringify(bad)}`);
    // What Forge receives on the next call: every stored tool_call has object arguments.
    const turn = chat.requests[1].messages.find((m) => m.tool_calls);
    assert.equal(turn.tool_calls[0].function.arguments, '{}', `stored for ${JSON.stringify(bad)}`); // scriptedChat also checks Forge's shape
    const result = JSON.parse(chat.requests[1].messages.at(-1).content);
    assert.ok(result.error, `refusal kept as the tool result for ${JSON.stringify(bad)}`);
  }
});

test('valid string arguments are stored as the same JSON object string', async () => {
  const str = { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', index: 0, function: { name: 'get_issue', arguments: '{"key":"X-1"}' } }] } }], usage: {} };
  const { agent, queue, chat } = setup([str, say('done')]);
  await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal(chat.requests[1].messages.find((m) => m.tool_calls).tool_calls[0].function.arguments, '{"key":"X-1"}');
  assert.equal(JSON.parse(chat.requests[1].messages.at(-1).content).result.key, 'X-1');
});

test('a call with no function, name or id still pairs with its tool result; a mixed turn runs the valid call', async () => {
  const reply = { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: [
    { type: 'function' }, // no id, no function
    null,
    { id: 't3', type: 'function', function: { name: 'get_issue', arguments: { key: 'X-1' } } }, // object args, the normal Forge shape
  ] } }], usage: {} };
  const { agent, queue, chat } = setup([reply, say('done')]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'done');
  const msgs = chat.requests[1].messages;
  const turn = msgs.find((m) => m.tool_calls);
  const ids = turn.tool_calls.map((c) => c.id);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every(Boolean));
  assert.ok(turn.tool_calls.every((c) => c.function.name && typeof c.function.arguments === 'string'));
  assert.equal(turn.tool_calls[2].function.arguments, '{"key":"X-1"}'); // object arguments are sent back as a string
  const results = msgs.filter((m) => m.role === 'tool');
  assert.deepEqual(results.map((m) => m.tool_call_id).sort(), [...ids].sort());
  assert.equal(JSON.parse(results.find((m) => m.tool_call_id === 't3').content).result.key, 'X-1');
});

test('calls beyond the per-turn limit are stored with string arguments too', async () => {
  const calls = Array.from({ length: 10 }, (_, i) => ({ id: `t${i}`, type: 'function', index: i, function: { name: 'get_issue', arguments: i === 9 ? '{bad' : { key: 'X-1' } } }));
  const { agent, queue, chat } = setup([{ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: calls } }], usage: {} }, say('done')]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'done');
  assert.equal(chat.requests[1].messages.find((m) => m.tool_calls).tool_calls[9].function.arguments, '{}');
});

test('the fake model rejects what Forge rejects', async () => {
  const { checkForgeRequest } = await import('./testing.js');
  const tc = (args) => ({ role: 'assistant', content: [], tool_calls: [{ id: 't1', type: 'function', function: { name: 'x', arguments: args } }] });
  const res = { role: 'tool', tool_call_id: 't1', content: '{}' };
  assert.throws(() => checkForgeRequest({ messages: [tc({ a: 1 }), res] }), /Cannot deserialize value of type String from object/);
  assert.throws(() => checkForgeRequest({ messages: [tc('{bad'), res] }), /valid dictionary/);
  assert.throws(() => checkForgeRequest({ messages: [tc('[1]'), res] }), /valid dictionary/);
  assert.throws(() => checkForgeRequest({ messages: [tc('{}')] }), /have no tool result/);
  assert.throws(() => checkForgeRequest({ messages: [{ role: 'assistant', content: '' }] }), /non-empty/);
  assert.doesNotThrow(() => checkForgeRequest({ messages: [tc('{"a":1}'), res] }));
});

test('duplicate tool-call ids and unencodable object arguments are stored safely', async () => {
  const big = { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: [
    { id: 'dup', type: 'function', function: { name: 'get_issue', arguments: '{"key":"X-1"}' } },
    { id: 'dup', type: 'function', function: { name: 'get_issue', arguments: { key: 'X-2', n: 10n } } },
  ] } }], usage: {} };
  const { agent, queue, chat } = setup([big, say('done')]);
  const { runId } = await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal((await agent.get(runId)).status, 'done'); // scriptedChat checked the shape Forge needs
  const calls = chat.requests[1].messages.find((m) => m.tool_calls).tool_calls;
  assert.equal(new Set(calls.map((c) => c.id)).size, 2);
  assert.equal(calls[1].function.arguments, '{}');
});
