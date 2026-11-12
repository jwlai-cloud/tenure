import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackFor } from './fallback.js';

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
