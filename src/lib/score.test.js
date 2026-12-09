import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score as scoreAt, summary, decide, blocksDone, workTypeOf, isReopen, THRESHOLDS } from './score.js';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const score = (signals) => scoreAt(signals, THRESHOLDS, NOW);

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

import { missionBrief } from './brief.js';
test('mission brief: goal, constraints, failures', () => {
  const b = missionBrief({
    issue: { key: 'TEN-1', summary: 'Add index to orders', reporter: { name: 'Lee', accountId: 'u1' } },
    text: 'Speed up order lookups. Must run online with no table lock. Never drop columns.',
    workType: 'migration',
    records: [{ agentName: 'Bot', signals: [{ type: 'reverted', issueKey: 'TEN-0', at: '2026-11-01' }, { type: 'completed', at: '2026-11-02' }] }],
  });
  assert.equal(b.goal, 'Add index to orders — Speed up order lookups.');
  assert.deepEqual(b.constraints, ['Must run online with no table lock.', 'Never drop columns.']);
  assert.equal(b.pastFailures.length, 1);
  assert.equal(b.pastFailures[0].workItem, 'TEN-0');
});

test('a completion counts only after 14 days with no later failure on the same item (ADR 0010)', () => {
  const at = (d) => `2026-11-${String(d).padStart(2, '0')}T00:00:00Z`;
  const done = (d, key) => ({ type: 'completed', issueKey: key, at: at(d) });
  // 3 old completions count; one 5 days old is pending; one reopened later is void.
  const r = score([done(1, 'A'), done(2, 'B'), done(3, 'C'), done(26, 'D'), done(10, 'E'), { type: 'reopened', issueKey: 'E', at: at(12) }]);
  assert.equal(r.counts.completed, 3);
  assert.equal(r.counts.reopened, 1);
  assert.equal(r.pending, 1);
  assert.match(summary(r, 'docs'), /1 more finished, waiting out the 14-day check/);
});

import { effectiveLevel } from './score.js';
test('a re-finished item counts again: only a failure after a completion voids it', () => {
  const at = (d) => `2026-11-${String(d).padStart(2, '0')}T00:00:00Z`;
  // Done day 1, reopened day 2 (dated at the event), done again day 3.
  const r = score([{ type: 'completed', issueKey: 'A', at: at(1) }, { type: 'reopened', issueKey: 'A', at: at(2) }, { type: 'completed', issueKey: 'A', at: at(3) }]);
  assert.equal(r.counts.completed, 1);
  assert.equal(r.counts.reopened, 1);
});
test('changes requested does not void a completion', () => {
  const r = score([{ type: 'completed', issueKey: 'A', at: '2026-11-01T00:00:00Z' }, { type: 'changes_requested', issueKey: 'A', at: '2026-11-02T00:00:00Z' }]);
  assert.equal(r.counts.completed, 1);
});
test('an approved level holds through a completion that does not count yet', () => {
  const override = { level: 'Supervised', at: '2026-11-25T00:00:00Z' };
  const pending = [{ type: 'completed', issueKey: 'A', at: '2026-11-26T00:00:00Z' }];
  assert.equal(effectiveLevel({ level: 'Probation' }, override, pending, NOW).level, 'Supervised');
  // Intended: a completion from before the approval that settles after it is new evidence, so it ends the
  // approved level, even when that demotes the agent (the safe direction).
  const counted = [{ type: 'completed', issueKey: 'A', at: '2026-11-12T00:00:00Z' }]; // counts from 26 Nov, after the override
  assert.equal(effectiveLevel({ level: 'Probation' }, override, counted, NOW).level, 'Probation');
});

test('workTypeOf: a risky label or component wins, so adding "docs" cannot make a migration safe (S1)', () => {
  assert.equal(workTypeOf({ labels: ['docs', 'migration'] }), 'migration');
  assert.equal(workTypeOf({ labels: ['docs'], components: ['Database'] }), 'database');
  assert.equal(workTypeOf({ labels: ['docs', 'tests'] }), 'docs');
  assert.equal(workTypeOf({ labels: [], components: ['Billing'] }), 'billing');
});

test('an approved agent-written signal ends an approved level; an unapproved one does not (S4)', () => {
  const override = { level: 'Trusted', at: '2026-11-20T00:00:00Z' };
  const base = [{ type: 'reverted', issueKey: 'A', at: '2026-11-01T00:00:00Z' }];
  const agentSignal = { type: 'reopened', issueKey: 'B', at: '2026-11-21T00:00:00Z', source: 'agent' };
  assert.equal(effectiveLevel({ level: 'Probation' }, override, [...base, agentSignal], NOW).level, 'Trusted');
  assert.equal(effectiveLevel({ level: 'Probation' }, override, [...base, { ...agentSignal, approvedBy: 'lead-1' }], NOW).level, 'Probation');
});

test('an unreviewed reopen voids the completion but is no penalty and ends no approved level (S5)', () => {
  const done = { type: 'completed', issueKey: 'D', at: '2026-11-01T00:00:00Z' };
  const unreviewed = { type: 'reopen_unreviewed', issueKey: 'D', at: '2026-11-02T00:00:00Z' };
  const r = score([done, unreviewed]);
  assert.equal(r.counts.completed ?? 0, 0); // voided
  assert.equal(r.counts.reopen_unreviewed, undefined); // not a sample
  assert.equal(r.samples, 0);
  const override = { level: 'Trusted', at: '2026-11-01T12:00:00Z' };
  assert.equal(effectiveLevel({ level: 'Supervised' }, override, [unreviewed], NOW).level, 'Trusted');
});
