// Pure part of issue #2: add the Tenure gate validator to transitions into Done statuses.
// Input is the response of POST /rest/api/3/workflows (with values.transitions expanded).
import { randomUUID } from 'node:crypto';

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
