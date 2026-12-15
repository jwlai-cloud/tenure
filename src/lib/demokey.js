// Where Load demo data puts its project on a site that may already have projects (#12).
// Pure, so it is unit-tested.
export const DEMO_NAME = 'Tenure Demo';
export const CANDIDATES = ['TNR', 'TNRD', 'TNR2', 'TNR3'];

// A project counts as Tenure's demo only with exactly the name Tenure gives it.
export const isOurs = (project) => {
  const name = String(project?.name ?? '');
  return name === DEMO_NAME || /^Tenure Demo \([A-Z0-9]+\)$/.test(name);
};

/**
 * existing: { [key]: project | null } for every candidate (null = Jira says there is no such project,
 * which also covers projects the user can't see).
 * -> { reuse: key } for the first candidate that is ours, else { create: [{ key, names }] } in order:
 *    each free key with the names to try. Jira refuses a create whose key or name is taken, and the
 *    caller moves on to the next name, then the next key.
 */
export function planDemoProject(candidates, existing) {
  const ours = candidates.find((k) => existing[k] && isOurs(existing[k]));
  if (ours) return { reuse: ours };
  return { create: candidates.filter((k) => existing[k] === null).map((key) => ({ key, names: [DEMO_NAME, `${DEMO_NAME} (${key})`] })) };
}

// The work type for demo work items (#11). "Task" by name where the project has it; otherwise (another
// template, or a site in another language) the first standard type that isn't an epic.
export function pickIssueType(types = []) {
  // Standard level only: not epics (1) or above (initiatives), not sub-tasks (-1).
  const usable = types.filter((t) => !t.subtask && (t.hierarchyLevel ?? 0) === 0 && !/^epic$/i.test(t.name ?? ''));
  return usable.find((t) => (t.untranslatedName ?? t.name) === 'Task') ?? usable[0] ?? null;
}

// Who the demo history belongs to (judge-path fix, 15 Dec). The Tenure Test Agent's Jira account may not
// exist on a site: new Forge agents only become assignable once their "Work item" surface is on. Without
// it, the history goes to the agent's name-only ledger ID, the same one check_autonomy uses for
// agentName "Tenure Test Agent", so the record card's numbers, the trust table and check_autonomy still work.
export function demoAgentIdentity(found, name, nameId) {
  return found?.accountId ? { accountId: found.accountId, name, nameOnly: false } : { accountId: nameId(name), name, nameOnly: true };
}

export const AGENT_SURFACE_HINT = 'Tenure Test Agent can\'t be assigned on this site yet, so assigning and the Done gate won\'t work. To fix it, an admin opens Rovo → Browse agents → Tenure Test Agent → ⋯ → Edit agent → Surfaces, turns on Work item (and checks admin.atlassian.com → AI and Rovo → Agents), then clicks Load demo data again. Until then, the trust table and check_autonomy with agentName "Tenure Test Agent" work.';
