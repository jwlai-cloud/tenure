// Pure part of issue #2: add the Tenure gate validator to transitions into Done statuses.
// Input is the response of POST /rest/api/3/workflows (with values.transitions expanded).
import { randomUUID } from 'node:crypto';
import { RISKY } from './score.js';

export const RULE_KEY = 'forge:expression-validator'; // what the workflow editor stores for a Forge validator

// The validator's extension ARI, from any module's localId of the same app and environment.
export const gateKeyFrom = (localId) => String(localId ?? '').replace(/\/static\/[^/]+$/, '/static/tenure-gate');

export function addGate({ statuses = [], workflows = [] }, gateKey, uuid = randomUUID) {
  const done = new Set(statuses.filter((s) => s.statusCategory === 'DONE').map((s) => s.statusReference));
  let changed = 0;
  let doneTransitions = 0;
  const out = workflows.map((w) => ({
    id: w.id,
    name: w.name,
    description: w.description,
    version: w.version,
    startPointLayout: w.startPointLayout,
    statuses: w.statuses,
    transitions: w.transitions.map((t) => {
      const validators = t.validators ?? [];
      if (!done.has(t.toStatusReference)) return t;
      doneTransitions++;
      if (validators.some((v) => v.parameters?.key === gateKey)) return t;
      changed++;
      return { ...t, validators: [...validators, { ruleKey: RULE_KEY, parameters: { key: gateKey, config: '', id: uuid() } }] };
    }),
  }));
  return { workflows: out, changed, doneTransitions };
}

// The newest assignee change in a changelog page (oldest first): { from, to } account IDs (null = unassigned).
// The gate uses it so moving work off a Probation agent to nobody, or to another agent, can't skip the block.
export function lastAssigneeChange(changelogValues = []) {
  for (const h of [...changelogValues].reverse()) {
    const it = [...(h.items ?? [])].reverse().find((i) => (i.fieldId ?? i.field) === 'assignee');
    if (it) return { from: it.from ?? null, to: it.to ?? null, at: h.created ?? null };
  }
  return null;
}

// Every account that was ever assignee in these changelog pages (from or to), oldest first, no repeats.
// The gate checks all of them, so a chain like Probation agent -> other agent -> nobody can't skip the block.
export function pastAssignees(changelogValues = []) {
  const ids = changelogValues.flatMap((h) => (h.items ?? []).filter((i) => (i.fieldId ?? i.field) === 'assignee').flatMap((i) => [i.from, i.to]));
  return [...new Set(ids.filter(Boolean))];
}

// Every risky work type the item has now or ever had: current labels and components, plus any label or
// component value in the changelog. Removing or out-ordering a risky label must not open the gate.
export function riskyTypes({ labels = [], components = [] } = {}, changelogValues = []) {
  const past = changelogValues.flatMap((h) => (h.items ?? [])
    .filter((i) => ['labels', 'components', 'component'].includes(String(i.fieldId ?? i.field).toLowerCase()))
    .flatMap((i) => `${i.fromString ?? ''} ${i.toString ?? ''}`.split(/\s+/)));
  const all = [...labels, ...components, ...past].map((t) => String(t ?? '').trim().toLowerCase()).filter(Boolean);
  return [...new Set(all.filter((t) => RISKY.includes(t)))];
}
