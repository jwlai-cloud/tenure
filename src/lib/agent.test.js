import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAgent, nameId, waitingForQueue, needsFallbackCheck } from './agent.js';

const person = { accountId: 'p1', name: 'Lee', isAgent: false };
const bot = { accountId: 'a1', name: 'Bot', isAgent: true };

test('person assignee is never scored as the agent (#20)', () => {
  assert.equal(pickAgent({ assignee: person }), null);
});

test('calling agent by name wins over a person assignee', () => {
  assert.deepEqual(pickAgent({ agentName: ' Tenure Test Agent ', assignee: person }), { by: 'name', name: 'Tenure Test Agent' });
});

test('explicit account ID wins over name and assignee', () => {
  assert.equal(pickAgent({ agentAccountId: 'x', agentName: 'Bot', assignee: bot }).accountId, 'x');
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
