import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackFor, capFrom, notRecorded } from './fallback.js';

test('a reopen review stopped at the daily cap records nothing and says so (S5)', () => {
  const f = fallbackFor({ status: 'stopped', reason: 'daily cap of 0 model calls reached', input: { event: 'reopened', agentName: 'Bot' } });
  assert.equal(f.voidCompletion, true);
  assert.match(f.comment, /daily limit was reached.*Nothing was recorded.*no longer counts/);
});

test('a failed take-over review only comments', () => {
  const f = fallbackFor({ status: 'failed', reason: 'model error', input: { event: 'taken_over' } });
  assert.equal(f.voidCompletion, false);
  assert.match(f.comment, /could not finish reviewing this take-over/);
  assert.doesNotMatch(f.comment, /no longer counts/); // nothing is voided for a take-over
});

test('nothing to do for finished runs, or when the review already recorded the signal', () => {
  assert.equal(fallbackFor({ status: 'done', input: { event: 'reopened' } }), null);
  assert.equal(fallbackFor({ status: 'awaiting_approval', input: { event: 'reopened' } }), null);
  assert.equal(fallbackFor({ status: 'stopped', input: { event: 'reopened' }, answer: { actions: [{ tool: 'record_outcome_signal', ok: true }] } }), null);
});

test('an unapproved agent_fault verdict is reported but still records nothing (S5)', () => {
  const stopped = { status: 'stopped', reason: 'budget', input: { event: 'reopened' } };
  const f = fallbackFor(stopped, 'agent_fault');
  assert.equal(f.voidCompletion, true);
  assert.match(f.comment, /verdict was agent_fault, but no person approved/);
  // Another cause found, or a person rejected the signal: the completion is not voided either.
  assert.equal(fallbackFor(stopped, 'scope_change').voidCompletion, false);
  assert.equal(fallbackFor({ ...stopped, answer: { actions: [{ tool: 'record_outcome_signal', decision: 'rejected', ok: false }] } }).voidCompletion, false);
});

test('cancelled, unknown events and missing input do nothing', () => {
  assert.equal(fallbackFor({ status: 'cancelled', input: { event: 'reopened' } }), null);
  assert.equal(fallbackFor({ status: 'failed', input: { event: 'other' } }), null);
  assert.equal(fallbackFor({ status: 'failed' }), null);
  assert.match(notRecorded('reopened', 'the review could not start'), /could not finish reviewing this reopen \(the review could not start\)/);
});

test('cap variable: whole numbers from 0, anything else is the default', () => {
  assert.equal(capFrom('0'), 0);
  assert.equal(capFrom(' 7 '), 7);
  for (const bad of [undefined, '', ' ', '-5', '2.5', 'abc']) assert.equal(capFrom(bad), 50, String(bad));
});
