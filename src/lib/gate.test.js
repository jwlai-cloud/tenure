import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addGate, gateKeyFrom, RULE_KEY } from './gate.js';

const KEY = 'ari:cloud:ecosystem::extension/app/env/static/tenure-gate';
const input = () => ({
  statuses: [
    { statusReference: 's1', statusCategory: 'IN_PROGRESS' },
    { statusReference: 's2', statusCategory: 'DONE' },
  ],
  workflows: [{ id: 'w', name: 'W', version: { id: 'v', versionNumber: 1 }, statuses: [], transitions: [
    { id: '31', toStatusReference: 's1', validators: [] },
    { id: '41', toStatusReference: 's2', validators: [] },
  ] }],
});

test('adds the gate only to transitions into Done', () => {
  const { workflows, changed } = addGate(input(), KEY, () => 'u1');
  assert.equal(changed, 1);
  assert.deepEqual(workflows[0].transitions[0].validators, []);
  assert.deepEqual(workflows[0].transitions[1].validators, [{ ruleKey: RULE_KEY, parameters: { key: KEY, config: '', id: 'u1' } }]);
});

test('running twice adds nothing', () => {
  const once = addGate(input(), KEY);
  const twice = addGate({ statuses: input().statuses, workflows: once.workflows }, KEY);
  assert.equal(twice.changed, 0);
});

test('gate key from another module localId', () => {
  assert.equal(gateKeyFrom('ari:cloud:ecosystem::extension/app/env/static/tenure-home'), KEY);
});

test('counts Done transitions even when nothing changes', () => {
  const once = addGate(input(), KEY);
  assert.equal(addGate({ statuses: input().statuses, workflows: once.workflows }, KEY).doneTransitions, 1);
  assert.equal(addGate({ statuses: [], workflows: input().workflows }, KEY).doneTransitions, 0);
});
