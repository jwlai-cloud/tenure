import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlm, parseJson, MODELS } from './index.js';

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
  assert.match(r.reason, /rate limited/);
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
