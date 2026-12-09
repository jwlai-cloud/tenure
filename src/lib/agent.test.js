import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cachedAppType, freshMiss, pickAgent, nameId, waitingForQueue, needsFallbackCheck, stricter, combineAnswers } from './agent.js';

const person = { accountId: 'p1', name: 'Lee', isAgent: false };
const bot = { accountId: 'a1', name: 'Bot', isAgent: true };

test('person assignee is never scored as the agent (#20)', () => {
  assert.equal(pickAgent({ assignee: person }), null);
});

test('calling agent by name wins over a person assignee', () => {
  assert.deepEqual(pickAgent({ agentName: ' Tenure Test Agent ', assignee: person }), { by: 'name', name: 'Tenure Test Agent' });
});

test('an account ID from the caller is ignored: it could borrow another agent\'s record (S2)', () => {
  assert.deepEqual(pickAgent({ agentAccountId: 'demo:cursor', assignee: bot }), { by: 'assignee', accountId: 'a1', name: 'Bot' });
  assert.equal(pickAgent({ agentAccountId: 'demo:cursor', assignee: person }), null);
});

test('stricter: denied beats require_review beats allowed; unknown counts as strictest (S2)', () => {
  const allowed = { decision: 'allowed' };
  const review = { decision: 'require_review' };
  const denied = { decision: 'denied' };
  assert.equal(stricter(review, denied), denied);
  assert.equal(stricter(denied, review), denied);
  assert.equal(stricter(allowed, review), review);
  assert.equal(stricter(review, allowed), review);
  assert.equal(stricter(allowed, { decision: 'weird' }).decision, 'weird');
});

test('agent assignee used when the caller names no agent', () => {
  assert.deepEqual(pickAgent({ assignee: bot }), { by: 'assignee', accountId: 'a1', name: 'Bot' });
  assert.deepEqual(pickAgent({ agentName: '  ', assignee: bot }).by, 'assignee');
});

test('name-only ledger ID is stable', () => {
  assert.equal(nameId(' Claude Code '), 'name:claude code');
});

test('waitingForQueue: only a queued run whose push failed', () => {
  assert.equal(waitingForQueue({ status: 'queued', reason: 'waiting for the queue; sweep() will push it again' }), true);
  assert.equal(waitingForQueue({ status: 'queued' }), false); // pushed, step not started yet
  assert.equal(waitingForQueue({ status: 'running', reason: 'waiting for the queue; sweep() will push it again' }), false);
  assert.equal(waitingForQueue(null), false);
});

test('needsFallbackCheck: recent failed or stopped runs only', () => {
  const now = Date.parse('2026-11-18T12:00:00Z');
  assert.equal(needsFallbackCheck({ status: 'failed', createdAt: '2026-11-18T08:00:00Z' }, now), true);
  assert.equal(needsFallbackCheck({ status: 'stopped', createdAt: '2026-11-18T08:00:00Z' }, now), true);
  assert.equal(needsFallbackCheck({ status: 'done', createdAt: '2026-11-18T08:00:00Z' }, now), false);
  assert.equal(needsFallbackCheck({ status: 'failed', createdAt: '2026-11-16T08:00:00Z' }, now), false); // older than a day
  assert.equal(needsFallbackCheck({ status: 'failed' }, now), false);
});

test('combineAnswers: a borrowed real agent name is capped; the agent assignee\'s stricter record wins; lookup failure keeps the assignee (S2)', () => {
  const allowed = { decision: 'allowed', reason: 'ok', agent: 'Cursor' };
  const denied = { decision: 'denied', reason: 'Probation', agent: 'TTA' };
  const review = { decision: 'require_review', reason: 'Supervised', agent: 'Claude Code' };
  // Person assignee, caller names a real Trusted Jira agent: capped at require_review.
  assert.equal(combineAnswers({ own: allowed, assignee: null, borrowed: 'Cursor' }).decision, 'require_review');
  // Name-only agent (Claude Code over MCP) with its own record: kept.
  assert.equal(combineAnswers({ own: review, assignee: null, borrowed: null }), review);
  // Agent assignee on Probation, caller names a new agent: denied, with the reason.
  const d = combineAnswers({ own: review, assignee: denied, borrowed: null });
  assert.equal(d.decision, 'denied');
  assert.match(d.reason, /assigned to TTA/);
  // Lookup failed, assignee denied: denied, not require_review.
  assert.equal(combineAnswers({ own: null, assignee: denied, lookupFailed: 'could not look up' }).decision, 'denied');
  // Lookup failed, no assignee: require_review with the lookup reason.
  assert.match(combineAnswers({ own: null, assignee: null, lookupFailed: 'could not look up' }).reason, /could not look up/);
});

test('cachedAppType: only real answers are cached or trusted; a cached "unknown" is looked up again (S8)', () => {
  assert.equal(cachedAppType('agent'), true);
  assert.equal(cachedAppType('connect'), true);
  for (const v of [undefined, null, '', 'unknown', 42]) assert.equal(cachedAppType(v), false, String(v));
});

test('freshMiss: a miss is remembered for 10 minutes, then looked up again (S8)', () => {
  const now = 1_000_000_000;
  assert.equal(freshMiss(`miss@${now - 60_000}`, now), true);
  assert.equal(freshMiss(`miss@${now - 11 * 60_000}`, now), false);
  assert.equal(freshMiss('agent', now), false);
  assert.equal(cachedAppType(`miss@${now}`), false);
});
