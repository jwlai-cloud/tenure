import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeFrontDoor } from './frontdoor.js';

const tool = (name, effect, run) => ({ name, effect, description: `${name} tool for tests`, schema: { type: 'object', properties: { key: { type: 'string' }, workType: { type: 'string' } }, additionalProperties: false }, run });

test('front door runs read tools with the caller\'s client and refuses writes', async () => {
  let seen;
  const door = makeFrontDoor({
    read: tool('get_work_item_history', 'read', async (args, ctx) => { seen = ctx.asApp(); return { key: args.key, cite: ctx.cite(args.key) }; }),
    write: tool('record_outcome_signal', 'write', async () => assert.fail('must not run')),
  });
  const out = await door.call('get_work_item_history', { key: 'TNR-1' }, 'user-client');
  assert.equal(seen, 'user-client');
  assert.equal(out.cite, 'TNR-1');
  await assert.rejects(door.call('record_outcome_signal', { key: 'TNR-1' }, 'user-client'), /not exposed/);
  await assert.rejects(door.call('get_work_item_history', { key: 'TNR-1', extra: 1 }, 'user-client'), (e) => e.badArgs === true);
});

test('mission brief is built from get_work_item and list_past_failures', async () => {
  const door = makeFrontDoor({
    item: { ...tool('get_work_item', 'read', async ({ key, full }) => ({ key, full, summary: 'Add index', description: 'Speed up lookups.\nMust run online.', workType: 'migration', reporter: { accountId: 'u1', name: 'Lee' }, assignee: { name: 'Bot', accountId: 'a1', accountType: 'app', appType: 'agent' } })), schema: { type: 'object', properties: { key: { type: 'string' }, full: { type: 'boolean' } }, additionalProperties: false } },
    fails: tool('list_past_failures', 'read', async () => ({ workType: 'migration', failures: [{ agent: 'Bot', outcome: 'reverted', workItem: 'TNR-102', note: 'locked a table', at: '2026-10-10' }, { agent: 'Bot', outcome: 'reopened', workItem: 'HR-7', note: 'secret project', at: '2026-10-11' }] })),
  });
  const b = await door.brief('TNR-1', 'user-client');
  assert.equal(b.workItem, 'TNR-1');
  assert.deepEqual(b.constraints, ['Must run online.']);
  assert.deepEqual(b.pastFailures.map((f) => [f.agent, f.outcome, f.workItem]), [['Bot', 'reverted', 'TNR-102']]);
  assert.equal(b.owners[1].isAgent, true);
  assert.equal(b.owners[0].accountId, 'u1');
});
