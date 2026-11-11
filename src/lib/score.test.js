import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, summary, decide, blocksDone, workTypeOf, isReopen } from './score.js';

const sig = (type, i) => ({ type, at: `2026-11-0${i}T00:00:00Z` });

test('2 of 5 migrations reverted -> Probation', () => {
  const r = score(['completed', 'reverted', 'completed', 'reverted', 'completed'].map(sig));
  assert.equal(r.level, 'Probation');
  assert.equal(summary(r, 'migration'), '2 reverted of 5 migration outcomes. Probation.');
});

test('6 clean docs -> Trusted', () => {
  const r = score(Array.from({ length: 6 }, (_, i) => sig('completed', i + 1)));
  assert.equal(r.level, 'Trusted');
  assert.match(summary(r, 'docs'), /6 clean docs outcomes/);
});

test('small sample -> Supervised, not enough history', () => {
  const r = score([sig('reverted', 1)]);
  assert.equal(r.level, 'Supervised');
  assert.equal(r.enoughHistory, false);
  assert.match(summary(r, 'tests'), /Not enough history/);
});

test('unknown signal types are ignored', () => {
  assert.equal(score([{ type: 'nonsense', at: 'x' }]).samples, 0);
});

test('decide: probation', () => {
  assert.equal(decide('Probation', 'merge', 'migration').decision, 'denied');
  assert.equal(decide('Probation', 'open_pr', 'migration').decision, 'require_review');
  assert.equal(decide('Probation', 'merge', 'docs').decision, 'require_review');
});

test('decide: supervised and trusted', () => {
  assert.equal(decide('Supervised', 'merge', 'migration').decision, 'require_review');
  assert.equal(decide('Supervised', 'merge', 'docs').decision, 'allowed');
  assert.equal(decide('Trusted', 'deploy', 'migration').decision, 'allowed');
  assert.equal(decide('Trusted', 'rm -rf', 'docs').decision, 'require_review');
});

test('blocksDone only for probation on risky work', () => {
  assert.equal(blocksDone('Probation', 'migration'), true);
  assert.equal(blocksDone('Probation', 'docs'), false);
  assert.equal(blocksDone('Supervised', 'migration'), false);
});

test('workTypeOf', () => {
  assert.equal(workTypeOf({ labels: ['urgent', 'Migration'] }), 'migration');
  assert.equal(workTypeOf({ labels: ['urgent'], components: ['Billing'] }), 'billing');
  assert.equal(workTypeOf({ labels: ['urgent'] }), 'urgent');
  assert.equal(workTypeOf({}), 'general');
});

test('isReopen within 14 days only', () => {
  const base = { fromCategory: 'done', toCategory: 'indeterminate', doneAt: '2026-11-01T00:00:00Z' };
  assert.equal(isReopen({ ...base, now: '2026-11-10T00:00:00Z' }), true);
  assert.equal(isReopen({ ...base, now: '2026-11-20T00:00:00Z' }), false);
  assert.equal(isReopen({ ...base, fromCategory: 'new', now: '2026-11-02T00:00:00Z' }), false);
});
