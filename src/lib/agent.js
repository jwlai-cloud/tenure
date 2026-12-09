// Which agent is asking? (issue #20, S2)
// Order: the name the caller gives, then the assignee if it is an agent. A person assignee is never
// scored as the agent. Callers choose their name, so when the work item is assigned to an agent and the
// caller names someone else, checkAutonomy answers with the stricter of the two (see `stricter`).
// There is no account ID input: a caller could pass another agent's ID and borrow its record.
export function pickAgent({ agentName, assignee } = {}) {
  const name = String(agentName ?? '').trim();
  if (name) return { by: 'name', name };
  if (assignee?.isAgent) return { by: 'assignee', accountId: assignee.accountId, name: assignee.name };
  return null;
}

// The stricter of two check_autonomy decisions: denied > require_review > allowed.
const RANK = { allowed: 0, require_review: 1, denied: 2 };
export const stricter = (a, b) => ((RANK[b?.decision] ?? 2) > (RANK[a?.decision] ?? 2) ? b : a);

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

// The final check_autonomy answer from its parts (S2). Callers choose their name, so:
// - own: the named agent's answer, or null if the name could not be looked up;
// - assignee: the answer for the work item's agent assignee, or null;
// - borrowed: the name matched a real Jira agent account that is not the assignee, so Tenure can't tell
//   the caller is that agent. It gets at most require_review, never that agent's "allowed".
export function combineAnswers({ own, assignee, borrowed, lookupFailed }) {
  const cap = { decision: 'require_review', reason: borrowed ? `${borrowed} is a Jira agent account and is not assigned to this work item, so Tenure can't confirm the caller is it. Ask a human before this step.` : lookupFailed };
  let out = own ?? { decision: 'require_review', reason: lookupFailed };
  if (borrowed && out.decision === 'allowed') out = { ...out, ...cap };
  if (assignee && assignee !== own && stricter(out, assignee) === assignee && assignee.decision !== out.decision) {
    out = { ...assignee, reason: `${assignee.reason} (The work item is assigned to ${assignee.agent}, so Tenure applies its record.)` };
  }
  return out;
}

// An appType worth caching or trusting from the cache. 'unknown' was cached by older versions on a miss (S8).
export const cachedAppType = (v) => typeof v === 'string' && v !== '' && v !== 'unknown' && !v.startsWith('miss@');

// A miss is remembered briefly ('miss@<ms>'), so an account that never returns an appType costs one lookup
// per 10 minutes, not one per panel load or Done, and a new agent is still picked up soon after.
export const MISS_TTL_MS = 10 * 60 * 1000;
export const freshMiss = (v, now = Date.now()) => typeof v === 'string' && v.startsWith('miss@') && now - Number(v.slice(5)) < MISS_TTL_MS;

// The MCP loop (#11 of the Fable list): who gets the credit when a person moves a work item to Done.
// The newest run reported in the last 14 days that names an agent; null if none. Name-only ledger IDs, so a
// report can't credit a real Jira agent account. ponytail: callers choose the name, as with check_autonomy;
// the hard gate reads the real assignee, so this record is advisory, and penalties still need an approved
// review (S5).
export const REPORT_CREDIT_MS = 14 * 24 * 3600 * 1000;
// Each report credits at most one Done (`credited`), so cycling Done and reopen can't start a review per
// cycle. Returns the report's index too, so the caller can mark it.
export function creditFromReports(reported = [], now = Date.now(), testAgentName = 'Tenure Test Agent') {
  const test = cleanName(testAgentName).toLowerCase();
  const candidates = reported
    .map((r, index) => ({ r, index, name: cleanName(r?.agentName) }))
    .filter(({ r, name }) => name && name.toLowerCase() !== test && !r.credited && now - Date.parse(r.at) <= REPORT_CREDIT_MS)
    .sort((a, b) => String(b.r.at).localeCompare(String(a.r.at)));
  const latest = candidates[0];
  return latest ? { agentId: nameId(latest.name), agentName: latest.name, index: latest.index } : null;
}

// A caller-chosen agent name, made safe to store, show in comments and put in a prompt: one line of
// printable characters, whitespace collapsed, Unicode-normalised (NFKC), at most 80 characters.
export function cleanName(v) {
  return String(v ?? '').normalize('NFKC').replace(/[\p{C}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}
