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

// A run whose first queue push failed stays queued with this reason until the shared runtime's
// sweep() pushes it again (up to about 10 minutes; hub ADR on queue backoff, #22).
export const waitingForQueue = (run) => run?.status === 'queued' && /^waiting for the queue/.test(String(run?.reason ?? ''));

// Reviewer runs the sweep may have failed ("step keeps timing out") never reach afterStep, so their rule
// fallback would be lost. Only recent ones: afterStep's once-key lasts 30 days, and an older run must
// not be recorded twice.
export const FALLBACK_LOOKBACK_MS = 24 * 3600 * 1000;
export const needsFallbackCheck = (run, now = Date.now()) =>
  ['failed', 'stopped'].includes(run?.status) && now - Date.parse(run?.createdAt ?? 0) < FALLBACK_LOOKBACK_MS;
