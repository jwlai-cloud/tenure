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

import { lastAssigneeChange } from './gate.js';
test('lastAssigneeChange: the newest assignee change, from and to account IDs (S1)', () => {
  const values = [
    { created: '1', items: [{ fieldId: 'assignee', from: null, to: 'agent-1' }] },
    { created: '2', items: [{ fieldId: 'status', from: '1', to: '3' }] },
    { created: '3', items: [{ field: 'assignee', from: 'agent-1', to: null }] },
  ];
  assert.deepEqual(lastAssigneeChange(values), { from: 'agent-1', to: null, at: '3' });
  assert.equal(lastAssigneeChange([{ items: [{ fieldId: 'status' }] }]), null);
  assert.equal(lastAssigneeChange(), null);
});

import { pastAssignees } from './gate.js';
test('pastAssignees: every account ever assigned, so a chain through another agent is still checked (S1)', () => {
  const values = [
    { items: [{ fieldId: 'assignee', from: null, to: 'probation-agent' }] },
    { items: [{ fieldId: 'assignee', from: 'probation-agent', to: 'other-agent' }] },
    { items: [{ field: 'assignee', from: 'other-agent', to: null }] },
  ];
  assert.deepEqual(pastAssignees(values), ['probation-agent', 'other-agent']);
});

import { riskyTypes } from './gate.js';
test('riskyTypes: current and past risky labels and components, all of them (S1)', () => {
  assert.deepEqual(riskyTypes({ labels: ['security', 'migration'] }), ['security', 'migration']);
  assert.deepEqual(riskyTypes({ labels: ['docs'] }, [{ items: [{ field: 'labels', fromString: 'migration docs', toString: 'docs' }] }]), ['migration']);
  assert.deepEqual(riskyTypes({ labels: [], components: ['Database'] }), ['database']);
  assert.deepEqual(riskyTypes({ labels: ['docs'] }, [{ items: [{ field: 'Component', fromString: null, toString: 'Billing' }] }]), []);
  assert.deepEqual(riskyTypes(), []);
});
