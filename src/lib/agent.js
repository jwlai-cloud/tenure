// Which agent is asking? (issue #20)
// Order: explicit account ID, then explicit name, then the assignee if it is an agent.
// A person assignee is never scored as the agent.
// ponytail: callers can claim any agent. Fine because check_autonomy is advisory; the hard
// gates (workflow validator, merge check) read the real assignee, not this.
export function pickAgent({ agentAccountId, agentName, assignee } = {}) {
  const id = String(agentAccountId ?? '').trim();
  if (id) return { by: 'id', accountId: id };
  const name = String(agentName ?? '').trim();
  if (name) return { by: 'name', name };
  if (assignee?.isAgent) return { by: 'assignee', accountId: assignee.accountId, name: assignee.name };
  return null;
}

// Ledger ID for an agent with no Jira account (e.g. Claude Code over MCP).
export const nameId = (name) => `name:${String(name).trim().toLowerCase()}`;
