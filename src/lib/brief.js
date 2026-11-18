// get_mission_brief, built from the work item and the ledger. Deterministic: no model call.
// Decisions are left out on purpose (Decision Drift Guard owns them, shared ADR 0005).
import { WEIGHTS } from './score.js';

const CONSTRAINT = /\b(must|must not|do not|don't|never|only|without|no more than|at most|keep)\b/i;
const BAD = new Set(Object.keys(WEIGHTS).filter((t) => WEIGHTS[t] < 0));

export function missionBrief({ issue, text, workType, records }) {
  const lines = String(text ?? '')
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const failures = records
    .flatMap((r) => r.signals.filter((s) => BAD.has(s.type)).map((s) => ({ agent: r.agentName ?? r.agentId, outcome: s.type, workItem: s.issueKey, note: s.note ?? '', at: s.at })))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
    .slice(0, 5);
  return {
    workItem: issue.key,
    goal: [issue.summary, lines.find((l) => !CONSTRAINT.test(l))].filter(Boolean).join(' — '),
    workType,
    owners: [
      issue.reporter && { role: 'reporter', name: issue.reporter.name, accountId: issue.reporter.accountId },
      issue.assignee && { role: 'assignee', name: issue.assignee.name, accountId: issue.assignee.accountId, isAgent: issue.assignee.isAgent },
    ].filter(Boolean),
    constraints: lines.filter((l) => CONSTRAINT.test(l)).slice(0, 10),
    pastFailures: failures,
    note: failures.length ? `Agents have failed ${workType} work before. Read pastFailures before you start.` : `No recorded agent failures on ${workType} work.`,
  };
}

// Brief claims for the panel and get_mission_brief. A claim the runtime marks failed: true cites only a
// failed read ("could not open X"): show it as "could not read", never as a finding (runtime README).
export function claimViews(answer) {
  const sourcesOf = (cites) => [...new Set((cites ?? []).map((t) => String(t).split(':').slice(1).join(':')))];
  return (answer?.claims ?? []).map((c) => (c.failed === true ? { text: c.text, sources: [], failed: true } : { text: c.text, sources: sourcesOf(c.cites) }));
}

// True when every kept claim cites only failed reads: the runtime then builds the summary from those claims,
// so the summary is a "could not read" note too, not a finding.
export const failureOnly = (answer) => (answer?.claims ?? []).length > 0 && answer.claims.every((c) => c.failed === true);
