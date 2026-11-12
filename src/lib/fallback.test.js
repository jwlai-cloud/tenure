import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackFor, capFrom } from './fallback.js';

test('a reopen review stopped at the daily cap falls back to the rule', () => {
  const f = fallbackFor({ status: 'stopped', reason: 'daily cap of 0 model calls reached', input: { event: 'reopened', agentName: 'Bot' } });
  assert.equal(f.signal, true);
  assert.match(f.comment, /daily limit was reached.*recorded the reopen against Bot/);
});

test('a failed take-over review only comments', () => {
  const f = fallbackFor({ status: 'failed', reason: 'model error', input: { event: 'taken_over' } });
  assert.equal(f.signal, false);
  assert.match(f.comment, /could not finish/);
});

test('nothing to do for finished runs, or when the review already recorded the signal', () => {
  assert.equal(fallbackFor({ status: 'done', input: { event: 'reopened' } }), null);
  assert.equal(fallbackFor({ status: 'awaiting_approval', input: { event: 'reopened' } }), null);
  assert.equal(fallbackFor({ status: 'stopped', input: { event: 'reopened' }, answer: { actions: [{ tool: 'record_outcome_signal', ok: true }] } }), null);
});

test('no rule signal when a person rejected the signal or the reviewer found another cause', () => {
  const stopped = { status: 'stopped', reason: 'budget', input: { event: 'reopened' } };
  assert.equal(fallbackFor({ ...stopped, answer: { actions: [{ tool: 'record_outcome_signal', decision: 'rejected', ok: false }] } }).signal, false);
  assert.equal(fallbackFor(stopped, 'scope_change').signal, false);
  assert.equal(fallbackFor(stopped, 'agent_fault').signal, true);
});

test('an approved signal that never succeeded still falls back; cancelled, unknown events and missing input do not', () => {
  assert.equal(fallbackFor({ status: 'stopped', input: { event: 'reopened' }, answer: { actions: [{ tool: 'record_outcome_signal', decision: 'approved', ok: false }] } }).signal, true);
  assert.equal(fallbackFor({ status: 'cancelled', input: { event: 'reopened' } }), null);
  assert.equal(fallbackFor({ status: 'failed', input: { event: 'other' } }), null);
  assert.equal(fallbackFor({ status: 'failed' }), null);
});

test('cap variable: whole numbers from 0, anything else is the default', () => {
  assert.equal(capFrom('0'), 0);
  assert.equal(capFrom(' 7 '), 7);
  for (const bad of [undefined, '', ' ', '-5', '2.5', 'abc']) assert.equal(capFrom(bad), 50, String(bad));
});
