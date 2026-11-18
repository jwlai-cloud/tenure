import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimViews, failureOnly } from './brief.js';

test('claimViews: a failed-read claim is marked, with no sources; others keep their sources', () => {
  const v = claimViews({ claims: [
    { text: 'Goal: add an index.', cites: ['c1:TNR-8', 'c1:TNR-8'] },
    { text: 'Could not open the linked page.', cites: ['c3:failed'], failed: true },
  ] });
  assert.deepEqual(v, [
    { text: 'Goal: add an index.', sources: ['TNR-8'] },
    { text: 'Could not open the linked page.', sources: [], failed: true },
  ]);
  assert.deepEqual(claimViews(null), []);
});

test('failureOnly: true only when every claim is a failed read', () => {
  assert.equal(failureOnly({ claims: [{ text: 'x', failed: true }] }), true);
  assert.equal(failureOnly({ claims: [{ text: 'x', failed: true }, { text: 'y', cites: ['c1:TNR-1'] }] }), false);
  assert.equal(failureOnly({ claims: [] }), false);
  assert.equal(failureOnly(null), false);
});
