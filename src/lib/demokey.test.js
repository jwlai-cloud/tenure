import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseDemoProject, CANDIDATES } from './demokey.js';

test('fresh site: TNR named Tenure Demo', () => {
  assert.deepEqual(chooseDemoProject(CANDIDATES, { TNR: null }), { key: 'TNR', create: true, name: 'Tenure Demo' });
});

test('our demo already there: reuse it', () => {
  assert.deepEqual(chooseDemoProject(CANDIDATES, { TNR: { name: 'Tenure Demo' } }), { key: 'TNR', create: false, name: 'Tenure Demo' });
});

test("someone else's TNR is left alone: next free key", () => {
  assert.deepEqual(chooseDemoProject(CANDIDATES, { TNR: { name: 'Treasury' }, TNRD: null }), { key: 'TNRD', create: true, name: 'Tenure Demo' });
});

test('the name is taken by another key: name carries the key', () => {
  assert.deepEqual(chooseDemoProject(CANDIDATES, { TNR: null }, ['Tenure Demo']), { key: 'TNR', create: true, name: 'Tenure Demo (TNR)' });
});

test('every candidate taken by others: null', () => {
  assert.equal(chooseDemoProject(CANDIDATES, { TNR: { name: 'a' }, TNRD: { name: 'b' }, TNR2: { name: 'c' }, TNR3: { name: 'd' } }), null);
});
