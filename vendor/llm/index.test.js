import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlm, parseJson, MODELS, claimDailySlot } from './index.js';

const memStore = () => {
  const m = new Map();
  return { get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), m };
};
const reply = (content) => async () => ({ choices: [{ message: { content } }] });
const validate = (o) => {
  if (typeof o?.n !== 'number') throw new Error('n must be a number');
  return { n: o.n };
};
const base = { system: 's', user: 'u', validate, fallback: () => ({ n: -1 }) };

test('parseJson takes the JSON object out of fenced or chatty output', () => {
  assert.deepEqual(parseJson('Sure!\n```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(() => parseJson('no json here'));
});

test('valid output is returned, stripped to the schema, and cached', async () => {
  const store = memStore();
  let calls = 0;
  const chat = async (req) => {
    calls++;
    assert.equal(req.model, MODELS.default);
    assert.equal('temperature' in req, false);
    return { choices: [{ message: { content: '{"n": 7, "extra": "dropped"}' } }] };
  };
  const llm = createLlm({ chat, store });
  assert.deepEqual(await llm(base), { value: { n: 7 }, source: 'model' });
  assert.deepEqual(await llm(base), { value: { n: 7 }, source: 'cache' });
  assert.equal(calls, 1);
});

test('schema failure falls back and is not cached', async () => {
  const store = memStore();
  const llm = createLlm({ chat: reply('{"n": "seven"}'), store });
  const r = await llm(base);
  assert.equal(r.source, 'fallback');
  assert.deepEqual(r.value, { n: -1 });
  assert.equal([...store.m.keys()].some((k) => k.startsWith('llm:cache:')), false);
});

test('non-JSON output, thrown errors and timeouts fall back', async () => {
  assert.equal((await createLlm({ chat: reply('I cannot do that'), store: memStore() })(base)).source, 'fallback');
  const boom = async () => {
    throw new Error('rate limited');
  };
  const r = await createLlm({ chat: boom, store: memStore() })(base);
  assert.equal(r.source, 'fallback');
  assert.equal(r.reason, 'model call failed'); // no raw error text: it can echo content
  const slow = () => new Promise((res) => setTimeout(() => res({}), 200));
  const t = await createLlm({ chat: slow, store: memStore() })({ ...base, timeoutMs: 10 });
  assert.match(t.reason, /timed out/);
});

test('content parts are joined', async () => {
  const llm = createLlm({ chat: reply([{ type: 'text', text: '{"n":' }, { type: 'text', text: ' 3}' }]), store: memStore() });
  assert.deepEqual((await llm(base)).value, { n: 3 });
});

test('daily cap stops model calls and falls back', async () => {
  let calls = 0;
  const chat = async () => (calls++, { choices: [{ message: { content: '{"n": 1}' } }] });
  const llm = createLlm({ chat, store: memStore(), dailyCap: 2 });
  await llm({ ...base, user: 'a' });
  await llm({ ...base, user: 'b' });
  const r = await llm({ ...base, user: 'c' });
  assert.equal(r.source, 'fallback');
  assert.equal(r.reason, 'daily cap reached');
  assert.equal(calls, 2);
});

test('claimDailySlot: concurrent calls never pass the cap', async () => {
  const m = new Map();
  const store = {
    get: async (k) => m.get(k),
    set: async (k, v, o) => {
      await new Promise((r) => setTimeout(r, Math.random() * 3)); // interleave callers
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) throw Object.assign(new Error('exists'), { code: 'KEY_ALREADY_EXISTS' });
      m.set(k, v);
    },
  };
  const results = await Promise.all(Array.from({ length: 40 }, () => claimDailySlot(store, { cap: 10 })));
  assert.equal(results.filter(Boolean).length, 10);
});

test('claimDailySlot: other storage errors are not swallowed', async () => {
  const store = { get: async () => undefined, set: async () => { throw new Error('network'); } };
  await assert.rejects(claimDailySlot(store, { cap: 5 }), /network/);
});

test('claimDailySlot repairs a hint a slow caller set too low', async () => {
  const m = new Map();
  let writes = 0;
  const store = {
    get: async (k) => m.get(k),
    set: async (k, v, o) => { writes++; if (o?.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) throw Object.assign(new Error('x'), { responseDetails: { status: 409 } }); m.set(k, v); },
  };
  for (let i = 0; i < 20; i++) await claimDailySlot(store, { cap: 20 });
  const day = new Date().toISOString().slice(0, 10);
  m.set(`llm:cap:${day}`, 3); // a slow caller wrote an old hint
  assert.equal(await claimDailySlot(store, { cap: 20 }), false);
  writes = 0;
  assert.equal(await claimDailySlot(store, { cap: 20 }), false);
  assert.equal(writes, 1); // straight to the repair write, no probing
});

test('isTaken: only a key conflict means taken', async () => {
  const { isTaken } = await import('./index.js');
  assert.equal(isTaken({ code: 'KEY_CONFLICT', responseDetails: { status: 409 } }), true);
  assert.equal(isTaken({ responseDetails: { status: 400 }, code: 'SOMETHING_ELSE' }), false);
  assert.equal(isTaken({ responseDetails: { status: 503 } }), false);
  assert.equal(isTaken(new Error('socket hang up')), false);
});

test('createLlm falls back instead of throwing when the cap store is down', async () => {
  const store = { get: async (k) => { if (k.startsWith('llm:cap')) throw new Error('kvs down'); }, set: async () => {} };
  const r = await createLlm({ chat: reply('{"n":1}'), store })(base);
  assert.equal(r.source, 'fallback');
  assert.equal(r.reason, 'storage error');
});

// ---- no personal data in logs (Marketplace security requirement 6) ----
import { safeReason } from './index.js';

test('fallback reasons never carry model output, validation text or response bodies', async () => {
  const leaky = 'Ann Lee (712020:abc) reassigned PROJ-7 "Payroll export"';
  const badJson = await createLlm({ chat: reply(`{"n": ${leaky}}`), store: memStore() })(base);
  assert.equal(badJson.reason, 'model output is not valid JSON');
  const invalid = await createLlm({ chat: reply('{"n": "x"}'), store: memStore() })({ ...base, validate: () => { throw new Error(`bad field near ${leaky}`); } });
  assert.equal(invalid.reason, 'model output failed validation');
  const api = await createLlm({ chat: async () => { throw Object.assign(new Error(leaky), { context: { status: 400, responseText: leaky } }); }, store: memStore() })(base);
  assert.equal(api.reason, 'model call failed (HTTP 400)');
  for (const r of [badJson, invalid, api]) assert.ok(!r.reason.includes('712020') && !r.reason.includes('Ann'));
  assert.equal(safeReason(new Error('reached its limit of 500000 tokens for model x')), 'model token limit reached');
  assert.throws(() => parseJson(`{${leaky}}`), (e) => e.message === 'model output is not valid JSON');
});
