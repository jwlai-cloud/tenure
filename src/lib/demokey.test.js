import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planDemoProject, isOurs, pickIssueType, CANDIDATES, demoAgentIdentity, AGENT_SURFACE_HINT } from './demokey.js';
import { nameId } from './agent.js';

const all = (over) => Object.fromEntries(CANDIDATES.map((k) => [k, null]).map(([k, v]) => [k, k in over ? over[k] : v]));

test('fresh site: create on TNR, Tenure Demo first', () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({})).create[0], { key: 'TNR', names: ['Tenure Demo', 'Tenure Demo (TNR)'] });
});

test('our demo on a later key wins over a free earlier key (no second demo project)', () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({ TNRD: { name: 'Tenure Demo' } })), { reuse: 'TNRD' });
});

test("someone else's TNR is skipped; later free keys are offered in order", () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({ TNR: { name: 'Treasury' } })).create.map((c) => c.key), ['TNRD', 'TNR2', 'TNR3']);
});

test('only the exact names count as ours', () => {
  assert.equal(isOurs({ name: 'Tenure Demo' }), true);
  assert.equal(isOurs({ name: 'Tenure Demo (TNRD)' }), true);
  assert.equal(isOurs({ name: 'Tenure Demos' }), false);
  assert.equal(isOurs({ name: 'Tenure Demo Foo' }), false);
});

test('every key taken by others: nothing to create', () => {
  assert.deepEqual(planDemoProject(CANDIDATES, all({ TNR: { name: 'a' }, TNRD: { name: 'b' }, TNR2: { name: 'c' }, TNR3: { name: 'd' } })), { create: [] });
});

test('pickIssueType: Task by name, else the first standard type, never an epic or sub-task (#11)', () => {
  const epic = { id: '1', name: 'Epic', hierarchyLevel: 1 };
  const sub = { id: '2', name: 'Subtask', subtask: true, hierarchyLevel: -1 };
  assert.equal(pickIssueType([epic, sub, { id: '3', name: 'Story', hierarchyLevel: 0 }, { id: '4', name: 'Task', hierarchyLevel: 0 }]).id, '4');
  assert.equal(pickIssueType([epic, sub, { id: '5', name: 'Tâche', hierarchyLevel: 0 }]).id, '5'); // a French site
  assert.equal(pickIssueType([epic, sub]), null);
  assert.equal(pickIssueType([{ id: '6', name: 'Initiative', hierarchyLevel: 2 }, { id: '7', name: 'Tâche', untranslatedName: 'Task', hierarchyLevel: 0 }, { id: '8', name: 'Bug', hierarchyLevel: 0 }]).id, '7');
  assert.equal(pickIssueType(undefined), null);
});

test('demoAgentIdentity: the real account when found, else the name-only ID check_autonomy uses (judge-path fix)', () => {
  assert.deepEqual(demoAgentIdentity({ accountId: 'acc-1' }, 'Tenure Test Agent', nameId), { accountId: 'acc-1', name: 'Tenure Test Agent', nameOnly: false });
  assert.deepEqual(demoAgentIdentity(null, 'Tenure Test Agent', nameId), { accountId: 'name:tenure test agent', name: 'Tenure Test Agent', nameOnly: true });
  assert.equal(demoAgentIdentity({}, 'Tenure Test Agent', nameId).nameOnly, true);
  assert.match(AGENT_SURFACE_HINT, /Edit agent → Surfaces, turns on Work item/);
  assert.match(AGENT_SURFACE_HINT, /admin\.atlassian\.com → AI and Rovo → Agents/);
});
