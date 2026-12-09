import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeTools } from './tools.js';
import { score, effectiveLevel } from '../lib/score.js';

// Fixed clock for the approved-level check: from 15 Nov 2026 the seeded completions settle (ADR 0010)
// and would end the override, so a real clock made these tests fail by date.
const NOW = Date.parse('2026-11-13T12:00:00Z');
// Two clocks on purpose: score() runs at 1 Dec so the seeded completions count (Probation, 5 samples),
// while the override check runs at 13 Nov, before they settle. src/store.js uses one real clock.

// In-memory ledger with the same shape as src/store.js.
function fakeStore(seed = {}) {
  const recs = structuredClone(seed);
  const ovr = {};
  const k = (a, w) => `${a}:${w}`;
  const record = async (agentId, workType) => {
    const r = recs[k(agentId, workType)] ?? { agentId, workType, signals: [] };
    return { ...r, ...effectiveLevel(score(r.signals, undefined, Date.parse('2026-12-01')), ovr[k(agentId, workType)], r.signals, NOW) };
  };
  return {
    recs,
    ovr,
    record,
    allRecords: async () => Promise.all(Object.values(recs).map((r) => record(r.agentId, r.workType))),
    addSignal: async ({ agentId, agentName, workType, type, issueKey, note, id, evidence, source, approvedBy, at = '2026-11-12T00:00:00Z' }) => {
      const r = (recs[k(agentId, workType)] ??= { agentId, agentName, workType, signals: [] });
      if (id && r.signals.some((s) => s.id === id)) return r;
      r.signals.push({ type, issueKey, note, at, id, evidence, source, ...(approvedBy ? { approvedBy } : {}) });
      return r;
    },
    setLevelOverride: async (agentId, workType, o) => {
      const key = k(agentId, workType);
      if (!(o.id && ovr[key]?.id === o.id)) ovr[key] = { at: '2026-11-13T00:00:00Z', ...o };
      return record(agentId, workType);
    },
  };
}

const route = (strings, ...vals) => strings.reduce((out, s, i) => out + s + (vals[i] ?? ''), '');
const ctx = (extra = {}) => ({ runId: 'r1', callId: 'c1', input: { issueKey: 'TNR-1', agentId: 'bot', workType: 'migration', event: 'reopened' }, idempotencyKey: 'r1:c1', cite: (id) => `c1:${id}`, asApp: () => 'app', log() {}, ...extra });
const sig = (type, i, issueKey) => ({ type, issueKey, at: `2026-11-0${i}T00:00:00Z` });
const probation = { 'bot:migration': { agentId: 'bot', agentName: 'Bot', workType: 'migration', signals: [sig('completed', 1, 'T-1'), sig('reverted', 2, 'T-2'), sig('completed', 3, 'T-3'), sig('reverted', 4, 'T-4'), sig('completed', 5, 'T-5')] } };

test('every tool follows the contract', () => {
  for (const t of Object.values(makeTools({ jira: async () => ({}), route, store: fakeStore() }))) {
    assert.match(t.name, /^[a-z][a-z0-9_]{0,63}$/);
    assert.ok(['read', 'write', 'irreversible'].includes(t.effect), t.name);
    assert.equal(t.schema.type, 'object');
    assert.equal(t.schema.additionalProperties, false);
    assert.ok(t.description.length > 20);
  }
});

test('only the two proposing tools write', () => {
  const tools = makeTools({ jira: async () => ({}), route, store: fakeStore() });
  assert.deepEqual(Object.values(tools).filter((t) => t.effect !== 'read').map((t) => t.name), ['record_outcome_signal', 'propose_level_change']);
  assert.equal(tools.recordVerdict.effect, 'read');
});

test('get_work_item reads as the app, cites the key and gives the work type', async () => {
  let seen;
  const jira = async (client, path) => {
    if (path.includes('/user/assignable/search')) return [{ accountId: 'a1', appType: 'agent' }];
    seen = { client, path };
    return { key: 'TNR-1', fields: { summary: 'Add index', labels: ['migration'], status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'a1', displayName: 'Bot', accountType: 'app' }, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Must run online.' }] }] } } };
  };
  const out = await makeTools({ jira, route, store: fakeStore() }).getWorkItem.run({ key: 'TNR-1' }, ctx());
  assert.equal(seen.client, 'app');
  assert.match(seen.path, /\/issue\/TNR-1\?/);
  assert.equal(out.cite, 'c1:TNR-1');
  assert.equal(out.workType, 'migration');
  assert.equal(out.description.trim(), 'Must run online.');
  assert.equal(out.assignee.appType, 'agent');
});

test('get_work_item_history keeps only status and assignee changes', async () => {
  const jira = async () => ({ values: [{ created: 't1', author: { displayName: 'Lee' }, items: [{ field: 'status', fromString: 'Done', toString: 'In Progress' }, { field: 'labels', toString: 'x' }] }] });
  const out = await makeTools({ jira, route, store: fakeStore() }).getWorkItemHistory.run({ key: 'TNR-1' }, ctx());
  assert.deepEqual(out.changes, [{ at: 't1', by: 'Lee', field: 'status', from: 'Done', to: 'In Progress' }]);
});

test('get_work_item_comments returns text, author and whether an app wrote it, scoped to the run', async () => {
  const jira = async (_c, path) => {
    assert.match(path, /\/issue\/TNR-1\/comment\?orderBy=-created/);
    return { comments: [{ created: 't2', author: { displayName: 'Lee', accountType: 'atlassian' }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Reopening: env section still says Node 18.' }] }] } }, { created: 't1', author: { displayName: 'tenure', accountType: 'app' }, body: { type: 'doc', content: [] } }] };
  };
  const tools = makeTools({ jira, route, store: fakeStore() });
  const out = await tools.getWorkItemComments.run({ key: 'TNR-1' }, ctx());
  assert.deepEqual(out.comments.map((c) => [c.by, c.byApp, c.text]), [['Lee', false, 'Reopening: env section still says Node 18.'], ['tenure', true, '']]);
  assert.equal(out.cite, 'c1:TNR-1');
  await assert.rejects(tools.getWorkItemComments.run({ key: 'HR-1' }, ctx()), /outside this run/);
});

test('record and failure lists can be cited even when empty', async () => {
  const tools = makeTools({ jira: null, route, store: fakeStore() });
  assert.equal((await tools.getAgentRecord.run({ agentId: 'x', workType: 'docs' }, ctx())).cite, 'c1:record:docs');
  assert.equal((await tools.listPastFailures.run({ workType: 'docs' }, ctx())).cite, 'c1:failures:docs');
});

test('list_past_failures returns bad outcomes only, newest first, cited', async () => {
  const out = await makeTools({ jira: null, route, store: fakeStore(probation) }).listPastFailures.run({ workType: 'migration' }, ctx());
  assert.deepEqual(out.failures.map((f) => f.workItem), ['T-4', 'T-2']);
  assert.equal(out.failures[0].cite, 'c1:T-4');
});

test('record_outcome_signal adds one signal, reads it back, and a retry adds nothing', async () => {
  const store = fakeStore(probation);
  const tool = makeTools({ jira: null, route, store }).recordOutcomeSignal;
  const args = { agentId: 'bot', workType: 'migration', type: 'reopened', workItem: 'TNR-1', evidence: 'T-5 moved from Done to In Progress by Lee.' };
  const out = await tool.run(args, ctx());
  await tool.run(args, ctx()); // same idempotencyKey
  assert.equal(store.recs['bot:migration'].signals.length, 6);
  assert.equal(out.recorded, true);
  assert.match(out.readBack, /1 reopened/);
});

test('propose_level_change applies the approved level until a newer signal', async () => {
  const store = fakeStore(probation);
  const tools = makeTools({ jira: null, route, store });
  const out = await tools.proposeLevelChange.run({ agentId: 'bot', workType: 'migration', level: 'Supervised', reason: 'Both reverts were spec problems.' }, ctx({ approvedBy: 'lead-1' }));
  assert.equal(store.ovr['bot:migration'].by, 'lead-1');
  assert.deepEqual([out.changed, out.from, out.to], [true, 'Probation', 'Supervised']);
  const rec = await tools.getAgentRecord.run({ agentId: 'bot', workType: 'migration' }, ctx());
  assert.deepEqual([rec.level, rec.computedLevel], ['Supervised', 'Probation']);
  await store.addSignal({ agentId: 'bot', workType: 'migration', type: 'reverted', issueKey: 'T-9', at: '2026-11-14T00:00:00Z' });
  assert.equal((await store.record('bot', 'migration')).level, 'Probation');
});

test('propose_level_change to the current level changes nothing', async () => {
  const store = fakeStore(probation);
  const out = await makeTools({ jira: null, route, store }).proposeLevelChange.run({ agentId: 'bot', workType: 'migration', level: 'Probation', reason: 'x' }, ctx());
  assert.equal(out.changed, false);
  assert.equal(store.ovr['bot:migration'], undefined);
});

test('work item tools refuse keys outside the run\'s project', async () => {
  const tools = makeTools({ jira: async () => assert.fail('must not call Jira'), route, store: fakeStore() });
  await assert.rejects(tools.getWorkItem.run({ key: 'SECRET-1' }, ctx()), /outside this run/);
  await assert.rejects(tools.getWorkItemHistory.run({ key: 'SECRET-1' }, ctx()), /outside this run/);
  await assert.rejects(tools.getWorkItem.run({ key: 'TNR-2' }, ctx({ input: {} })), /outside this run/);
});

test('history reads the last page when there are more than 100 changes', async () => {
  const paths = [];
  const jira = async (_c, path) => {
    paths.push(path);
    return path.includes('startAt=150')
      ? { isLast: true, total: 250, values: [{ created: 'new', items: [{ field: 'status', fromString: 'Done', toString: 'To Do' }] }] }
      : { isLast: false, total: 250, values: [{ created: 'old', items: [{ field: 'status', toString: 'Done' }] }] };
  };
  const out = await makeTools({ jira, route, store: fakeStore() }).getWorkItemHistory.run({ key: 'TNR-1' }, ctx());
  assert.equal(paths.length, 2);
  assert.equal(out.changes[0].at, 'new');
  assert.equal(out.earlierChangesOmitted, true);
});

test('an unapproved agent-written signal does not end an approved level; a retry does not re-apply it', async () => {
  const store = fakeStore(probation);
  const tools = makeTools({ jira: null, route, store });
  const args = { agentId: 'bot', workType: 'migration', level: 'Supervised', reason: 'Spec problems.' };
  await tools.proposeLevelChange.run(args, ctx());
  await tools.recordOutcomeSignal.run({ agentId: 'bot', workType: 'migration', type: 'reopened', workItem: 'TNR-1', evidence: 'x' }, ctx({ idempotencyKey: 'r1:c2' }));
  store.recs['bot:migration'].signals.at(-1).at = '2026-11-14T00:00:00Z';
  assert.equal((await store.record('bot', 'migration')).level, 'Supervised');
  // An observed signal ends it; the retried approval (same key) must not bring it back.
  await store.addSignal({ agentId: 'bot', workType: 'migration', type: 'reopened', issueKey: 'T-9', at: '2026-11-15T00:00:00Z' });
  await tools.proposeLevelChange.run(args, ctx());
  assert.equal((await store.record('bot', 'migration')).level, 'Probation');
});

test('write tools refuse another agent, work type or work item', async () => {
  const tools = makeTools({ jira: null, route, store: fakeStore(probation) });
  const base = { agentId: 'bot', workType: 'migration', type: 'reopened', workItem: 'TNR-1', evidence: 'x' };
  await assert.rejects(tools.recordOutcomeSignal.run({ ...base, agentId: 'other' }, ctx()), /this run's agent/);
  await assert.rejects(tools.recordOutcomeSignal.run({ ...base, workType: 'docs' }, ctx()), /this run's work type/);
  await assert.rejects(tools.recordOutcomeSignal.run({ ...base, workItem: 'TNR-2' }, ctx()), /this run's work item/);
  await assert.rejects(tools.proposeLevelChange.run({ agentId: 'other', workType: 'migration', level: 'Trusted', reason: 'x' }, ctx()), /this run's agent/);
});

test('an outcome signal is dated at the event, not at the approval', async () => {
  const store = fakeStore(probation);
  const tools = makeTools({ jira: null, route, store });
  const c = ctx({ input: { issueKey: 'TNR-1', agentId: 'bot', workType: 'migration', event: 'reopened', eventAt: '2026-11-10T08:00:00Z' } });
  await tools.recordOutcomeSignal.run({ agentId: 'bot', workType: 'migration', type: 'reopened', workItem: 'TNR-1', evidence: 'x' }, c);
  assert.equal(store.recs['bot:migration'].signals.at(-1).at, '2026-11-10T08:00:00Z');
});

test('search_related_work: JQL built only from checked values, same project, cited', async () => {
  let body;
  const jira = async (_c, path, opts) => { body = opts.body; assert.match(path, /search\/jql/); return { issues: [{ key: 'TNR-102', fields: { summary: 'Index orders', status: { name: 'Done' }, assignee: { displayName: 'Bot' } } }] }; };
  const tools = makeTools({ jira, route, store: fakeStore() });
  const out = await tools.searchRelatedWork.run({ key: 'TNR-1', workType: 'migration' }, ctx());
  assert.equal(body.jql, 'project = "TNR" AND labels = "migration" AND key != "TNR-1" ORDER BY updated DESC');
  assert.equal(out.items[0].cite, 'c1:TNR-102');
  await assert.rejects(tools.searchRelatedWork.run({ key: 'HR-1', workType: 'migration' }, ctx()), /outside this run/);
});

test('get_linked_pages keeps https links only and cites each page', async () => {
  const jira = async () => [
    { globalId: 'appId=1&pageId=42', application: { type: 'com.atlassian.confluence' }, object: { title: 'ADR-012', url: 'https://x.atlassian.net/wiki/spaces/D/pages/42' } },
    { id: 7, object: { title: 'bad', url: 'javascript:alert(1)' } },
  ];
  const out = await makeTools({ jira, route, store: fakeStore() }).getLinkedPages.run({ key: 'TNR-1' }, ctx());
  assert.equal(out.pages.length, 1);
  assert.equal(out.pages[0].kind, 'confluence page');
  assert.equal(out.pages[0].cite, 'c1:page:appId=1&pageId=42');
});

test('list_past_failures can be limited to the run\'s project', async () => {
  const seed = { 'bot:migration': { agentId: 'bot', agentName: 'Bot', workType: 'migration', signals: [{ type: 'reverted', issueKey: 'TNR-2', at: '2026-11-01' }, { type: 'reverted', issueKey: 'HR-7', at: '2026-11-02' }] } };
  const tools = makeTools({ jira: null, route, store: fakeStore(seed) });
  const all = await tools.listPastFailures.run({ workType: 'migration' }, ctx());
  const mine = await tools.listPastFailures.run({ workType: 'migration' }, ctx({ input: { issueKey: 'TNR-1', projectOnly: true } }));
  assert.deepEqual(all.failures.map((f) => f.workItem).sort(), ['HR-7', 'TNR-2']);
  assert.deepEqual(mine.failures.map((f) => f.workItem), ['TNR-2']);
});

test('hostile keys and work types never reach JQL', async () => {
  const tools = makeTools({ jira: async () => assert.fail('must not call Jira'), route, store: fakeStore() });
  await assert.rejects(tools.searchRelatedWork.run({ key: 'TNR-1" OR project = "HR', workType: 'migration' }, ctx()), /not a work item key/);
  await assert.rejects(tools.searchRelatedWork.run({ key: 'TNR-1', workType: 'x" OR project = "HR' }, ctx()), /not a work type/);
  await assert.rejects(tools.getWorkItem.run({ key: 'TNR-1 OR 1=1' }, ctx()), /not a work item key/);
});

test('restricted comments and secured issues are left out', async () => {
  const comments = { comments: [{ created: 't', author: { displayName: 'A' }, body: { type: 'doc', content: [] } }, { created: 't', author: { displayName: 'B' }, visibility: { type: 'role', value: 'Admins' }, body: { type: 'doc', content: [] } }, { created: 't', author: { displayName: 'C' }, jsdPublic: false, body: { type: 'doc', content: [] } }] };
  const c = await makeTools({ jira: async () => comments, route, store: fakeStore() }).getWorkItemComments.run({ key: 'TNR-1' }, ctx());
  assert.deepEqual(c.comments.map((x) => x.by), ['A']);
  const issues = { issues: [{ key: 'TNR-2', fields: { summary: 'open' } }, { key: 'TNR-3', fields: { summary: 'secret', security: { id: '1' } } }] };
  const r = await makeTools({ jira: async () => issues, route, store: fakeStore() }).searchRelatedWork.run({ key: 'TNR-1', workType: 'docs' }, ctx());
  assert.deepEqual(r.items.map((x) => x.key), ['TNR-2']);
});

test('get_work_item and comments list keys from other projects as notRead, each citable (#52)', async () => {
  const jira = async (_c, path) => (path.includes('/comment')
    ? { comments: [{ created: 't', author: { displayName: 'Lee' }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Blocked by OPS-12 and TNR-3.' }] }] } }] }
    : { key: 'TNR-1', fields: { summary: 'Fix HR-7 link', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See HR-7 and TNR-2, also HR-7. Use UTF-8 and SHA-256.' }] }] }, labels: ['docs'] } });
  const tools = makeTools({ jira, route, store: fakeStore() });
  const item = await tools.getWorkItem.run({ key: 'TNR-1' }, ctx());
  assert.deepEqual(item.notRead.map((n) => [n.key, n.cite]), [['HR-7', 'c1:notread:HR-7']]); // once, same project left out
  const c = await tools.getWorkItemComments.run({ key: 'TNR-1' }, ctx());
  assert.deepEqual(c.notRead.map((n) => n.key), ['OPS-12']);
});

test('notReadIn lists nothing without a project, and keeps notRead ahead of long fields', async () => {
  const { notReadIn } = await import('./tools.js');
  assert.deepEqual(notReadIn(['HR-7'], { input: {}, cite: (id) => id }), []);
  const jira = async () => ({ key: 'TNR-1', fields: { summary: 'HR-7', description: null, labels: [] } });
  const item = await makeTools({ jira, route, store: fakeStore() }).getWorkItem.run({ key: 'TNR-1' }, ctx());
  assert.ok(Object.keys(item).indexOf('notRead') < Object.keys(item).indexOf('description'));
});

test('write tools refuse a wrong target in precheck, before anyone is asked to approve', () => {
  const tools = makeTools({ jira: null, route, store: fakeStore(probation) });
  const c = ctx();
  assert.match(tools.recordOutcomeSignal.precheck({ agentId: 'other', workType: 'migration', workItem: 'TNR-1' }, c), /this run's agent/);
  assert.match(tools.recordOutcomeSignal.precheck({ agentId: 'bot', workType: 'migration', workItem: 'TNR-2' }, c), /this run's work item/);
  assert.equal(tools.recordOutcomeSignal.precheck({ agentId: 'bot', workType: 'migration', workItem: 'TNR-1', type: 'reopened' }, c), undefined);
  assert.match(tools.proposeLevelChange.precheck({ agentId: 'bot', workType: 'docs' }, c), /this run's work type/);
  assert.equal(tools.proposeLevelChange.precheck({ agentId: 'bot', workType: 'migration' }, c), undefined);
});

test('record_outcome_signal: only the run\'s own event type, and the name from the run, not the model (S6)', async () => {
  const { signalProblem } = await import('./tools.js');
  const store = fakeStore(probation);
  const tool = makeTools({ jira: null, route, store }).recordOutcomeSignal;
  const c = ctx({ input: { issueKey: 'TNR-1', agentId: 'bot', agentName: 'Bot', workType: 'migration', event: 'reopened' } });
  assert.match(tool.precheck({ agentId: 'bot', workType: 'migration', workItem: 'TNR-1', type: 'reverted' }, c), /one of reopened, taken_over/);
  assert.match(tool.precheck({ agentId: 'bot', workType: 'migration', workItem: 'TNR-1', type: 'taken_over' }, c), /this run's event \(reopened\)/);
  assert.equal(tool.precheck({ agentId: 'bot', workType: 'migration', workItem: 'TNR-1', type: 'reopened' }, c), undefined);
  await assert.rejects(tool.run({ agentId: 'bot', workType: 'migration', type: 'completed', workItem: 'TNR-1', evidence: 'x' }, c), /one of reopened/);
  assert.deepEqual(tool.schema.properties.type.enum, ['reopened', 'taken_over']);
  let stored;
  store.addSignal = async (sig) => { stored = sig; };
  store.record = async () => ({ level: 'Probation', samples: 6, signals: [] });
  await tool.run({ agentId: 'bot', agentName: 'Totally Someone Else', workType: 'migration', type: 'reopened', workItem: 'TNR-1', evidence: 'x' }, c);
  assert.equal(stored.agentName, 'Bot');
  assert.match(signalProblem('reopened', { input: {} }), /records no outcome/); // no event on the run: fail closed
});

test('an approved record_outcome_signal ends an approved level (S4)', async () => {
  const store = fakeStore(probation);
  const tools = makeTools({ jira: null, route, store });
  await tools.proposeLevelChange.run({ agentId: 'bot', workType: 'migration', level: 'Supervised', reason: 'x' }, ctx({ approvedBy: 'lead-1' }));
  assert.equal((await store.record('bot', 'migration')).level, 'Supervised');
  await tools.recordOutcomeSignal.run({ agentId: 'bot', workType: 'migration', type: 'reopened', workItem: 'TNR-1', evidence: 'x' }, ctx({ approvedBy: 'lead-1', idempotencyKey: 'r2:c1', input: { issueKey: 'TNR-1', agentId: 'bot', agentName: 'Bot', workType: 'migration', event: 'reopened', eventAt: '2026-11-14T00:00:00Z' } }));
  assert.equal((await store.record('bot', 'migration')).level, 'Probation');
});
