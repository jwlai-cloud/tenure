import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planDemoProject, isOurs, CANDIDATES } from './demokey.js';

const all = (over) => Object.fromEntries(CANDIDATES.map((k) => [k, null]).map(([k, v]) => [k, k in over ? over[k] : v]));

test('fresh site: create on TNR, Tenure Demo first', () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({})).create[0], { key: 'TNR', names: ['Tenure Demo', 'Tenure Demo (TNR)'] });
});

test('our demo on a later key wins over a free earlier key (no second demo project)', () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({ TNRD: { name: 'Tenure Demo' } })), { reuse: 'TNRD' });
});

test("someone else's TNR is skipped; later free keys are offered in order", () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({ TNR: { name: 'Treasury' } })).create.map((c) => c.key), ['TNRD', 'TNR2', 'TNR3']);
});

test('only the exact names count as ours', () => {
  assert.equal(isOurs({ name: 'Tenure Demo' }), true);
  assert.equal(isOurs({ name: 'Tenure Demo (TNRD)' }), true);
  assert.equal(isOurs({ name: 'Tenure Demos' }), false);
  assert.equal(isOurs({ name: 'Tenure Demo Foo' }), false);
});

test('every key taken by others: nothing to create', () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({ TNR: { name: 'a' }, TNRD: { name: 'b' }, TNR2: { name: 'c' }, TNR3: { name: 'd' } })), { create: [] });
});
