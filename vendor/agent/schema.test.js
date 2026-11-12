import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defineTools, checkArgs, createAgent } from './index.js';
import { memoryKvs, memoryQueue, drain, scriptedChat, say, callTools } from './testing.js';

const tool = (schema) => [...defineTools([{ name: 't', description: '', effect: 'write', run() {}, schema }]).values()][0];

// The case from Tenure's review: a pattern pins a Jira key to one project.
const pinned = tool({
  type: 'object', additionalProperties: false, required: ['key', 'level'],
  properties: {
    key: { type: 'string', pattern: '^TEN-[0-9]+$', title: 'Work item key' },
    level: { type: 'string', enum: ['supervised', 'probation'] },
    note: { type: 'string', minLength: 3, maxLength: 10 },
    score: { type: 'integer', minimum: 0, maximum: 5 },
    weight: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
    tags: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', pattern: '^[a-z]+$' } },
    kind: { const: 'outcome' },
  },
});

test('valid arguments pass', () => {
  assert.deepEqual(checkArgs(pinned, { key: 'TEN-12', level: 'probation', note: 'ok!', score: 5, weight: 0.5, tags: ['a'], kind: 'outcome' }).ok, true);
});

test('a pattern mismatch is rejected: the model cannot widen a key to another project', () => {
  assert.match(checkArgs(pinned, { key: 'OPS-12', level: 'probation' }).error, /args.key: must match \^TEN-\[0-9\]\+\$/);
  assert.match(checkArgs(pinned, { key: 'TEN-12 OR project = OPS', level: 'probation' }).error, /args.key: must match/);
});

test('an enum mismatch is rejected', () => {
  assert.match(checkArgs(pinned, { key: 'TEN-1', level: 'trusted' }).error, /args.level: must be one of "supervised", "probation"/);
});

test('an extra property is rejected', () => {
  assert.match(checkArgs(pinned, { key: 'TEN-1', level: 'probation', project: 'OPS' }).error, /args.project: not allowed/);
});

test('lengths, bounds, item counts and const are enforced', () => {
  const base = { key: 'TEN-1', level: 'probation' };
  const err = (extra) => checkArgs(pinned, { ...base, ...extra }).error;
  assert.match(err({ note: 'no' }), /at least 3 characters/);
  assert.match(err({ note: 'x'.repeat(11) }), /at most 10 characters/);
  assert.equal(checkArgs(pinned, { ...base, note: '😀😀😀' }).ok, true); // code points, not UTF-16 units
  assert.match(err({ score: 6 }), /args.score: at most 5/);
  assert.match(err({ score: -1 }), /args.score: at least 0/);
  assert.match(err({ weight: 1 }), /less than 1/);
  assert.match(err({ weight: 0 }), /more than 0/);
  assert.match(err({ tags: [] }), /at least 1 items/);
  assert.match(err({ tags: ['a', 'b', 'c'] }), /at most 2 items/);
  assert.match(err({ tags: ['A'] }), /args.tags\[0\]: must match/);
  assert.match(err({ kind: 'other' }), /args.kind: must be "outcome"/);
});

test('a schema with a keyword the check would ignore fails at registration', () => {
  for (const [schema, msg] of [
    [{ type: 'object', properties: { key: { type: 'string', format: 'email' } } }, /keyword "format" is not supported/],
    [{ type: 'object', properties: { key: { anyOf: [{ type: 'string' }] } } }, /keyword "anyOf" is not supported/],
    [{ type: 'object', patternProperties: {} }, /keyword "patternProperties"/],
    [{ type: 'object', additionalProperties: { type: 'string' } }, /additionalProperties must be true or false/],
    [{ type: 'object', properties: { k: { type: 'string', pattern: '(' } } }, /pattern does not compile/],
    [{ type: 'object', properties: { k: { type: 'array', items: [{ type: 'string' }] } } }, /tuples are not supported/],
    [{ type: 'object', properties: { k: { type: 'strin' } } }, /unknown type "strin"/],
    [{ type: 'object', properties: { k: { type: 'string', maxLength: '10' } } }, /maxLength must be a non-negative integer/],
  ]) assert.throws(() => tool(schema), msg);
});

test('createAgent fails at startup on an unsupported keyword', () => {
  const bad = { name: 'bad', description: '', effect: 'read', run() {}, schema: { type: 'object', properties: { q: { type: 'string', format: 'uri' } } } };
  assert.throws(() => createAgent({ name: 'x', chat() {}, kvs: memoryKvs(), queue: memoryQueue(), api: {}, tools: [bad], system: 's' }), /bad: schema.properties.q: keyword "format"/);
});

test('a model call that breaks the pattern is a tool error and the tool never runs', async () => {
  let ran = 0;
  const t = { name: 'set_level', description: '', effect: 'read', schema: { type: 'object', required: ['key'], properties: { key: { type: 'string', pattern: '^TEN-[0-9]+$' } } }, run: async () => { ran += 1; } };
  const chat = scriptedChat([callTools(['set_level', { key: 'OPS-1' }]), say('ok')]);
  const queue = memoryQueue();
  const agent = createAgent({ name: 'pin', chat, kvs: memoryKvs(), queue, api: {}, tools: [t], system: 's', log() {} });
  await agent.start({ goal: 'g' });
  await drain(agent, queue);
  assert.equal(ran, 0);
  assert.match(JSON.parse(chat.requests[1].messages.at(-1).content).error, /invalid arguments: args.key: must match/);
});

// ---- security review findings (PR #27) ----

test('prototype keys in arguments are rejected unless the schema declares them', () => {
  const open = tool({ type: 'object', properties: { k: { type: 'string' } } }); // additionalProperties not false
  assert.match(checkArgs(open, JSON.parse('{"k":"a","__proto__":{"admin":true}}')).error, /args.__proto__: not allowed/);
  assert.match(checkArgs(open, { k: 'a', constructor: { prototype: {} } }).error, /args.constructor: not allowed/);
  const declared = tool({ type: 'object', properties: { constructor: { type: 'string', pattern: '^x$' } } });
  assert.match(checkArgs(declared, { constructor: 'y' }).error, /args.constructor: must match/);
  assert.throws(() => tool(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}')), /"__proto__" is not allowed/);
});

test('a nested-quantifier pattern fails at registration, and a long string never reaches the regex', () => {
  assert.throws(() => tool({ type: 'object', properties: { s: { type: 'string', pattern: '^(a+)+$' } } }), /nested quantifier/);
  const t = tool({ type: 'object', properties: { s: { type: 'string', maxLength: 10, pattern: '^a*$' } } });
  const t0 = Date.now();
  assert.match(checkArgs(t, { s: 'a'.repeat(200_000) }).error, /longer than 100000/);
  assert.match(checkArgs(t, { s: 'a'.repeat(50) }).error, /at most 10 characters/);
  assert.ok(Date.now() - t0 < 500);
});

test('the tool gets a JSON copy of the arguments', () => {
  const t = tool({ type: 'object', properties: { e: { type: 'array', items: { type: 'null' } } } });
  assert.deepEqual(checkArgs(t, { e: [null] }).value, { e: [null] });
  const r = checkArgs(t, { e: [NaN] }); // a caller object, not model JSON
  assert.deepEqual(r.value, { e: [null] });
  const circ = {}; circ.self = circ;
  assert.equal(checkArgs(t, circ).error, 'args: not JSON');
});

test('type-specific keywords need a type; null or empty type is rejected', () => {
  assert.throws(() => tool({ type: 'object', properties: { x: { pattern: '^a$' } } }), /pattern needs type "string"/);
  assert.throws(() => tool({ type: 'object', properties: { x: { items: { type: 'string' } } } }), /items needs type "array"/);
  assert.doesNotThrow(() => tool({ type: 'object', properties: { x: { type: 'integer', minimum: 0 } } }));
  assert.throws(() => tool({ type: 'object', properties: { x: { type: null } } }), /at least one type/);
  assert.throws(() => tool({ type: 'object', properties: { x: { type: [] } } }), /at least one type/);
});

test('a duck-typed "zod" object without _zod is not trusted', () => {
  const fake = { safeParse: (x) => ({ success: true, data: x }), toJSONSchema: () => ({ type: 'object' }) };
  assert.throws(() => tool(fake), /zod schemas need zod 4/);
});
