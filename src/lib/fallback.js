// What Tenure does when a review ends without an answer (daily cap, budget, model or queue failure).
// Issue #8. Pure, so it is unit-tested; src/agent/index.js applies it after each step.
// `verdict` is the cause the reviewer recorded with record_verdict before it stopped, if any.
// -> null (nothing to do) or { signal: boolean, comment: string }
export function fallbackFor(run, verdict = null) {
  if (!run || !['stopped', 'failed'].includes(run.status)) return null;
  const signalActions = (run.answer?.actions ?? []).filter((a) => a.tool === 'record_outcome_signal');
  if (signalActions.some((a) => a.ok)) return null; // the review already recorded it
  const { event, agentName = 'the agent' } = run.input ?? {};
  const why = /daily cap/i.test(run.reason ?? '') ? "the reviewer's daily limit was reached" : 'the review could not finish';
  // A person rejected the reviewer's signal, or the reviewer had already found it was not the
  // agent's doing: the rule must not override that.
  const decidedNot = signalActions.some((a) => a.decision === 'rejected') || (verdict && verdict !== 'agent_fault');
  if (event === 'reopened' && !decidedNot) {
    return { signal: true, comment: `Tenure could not review this reopen (${why}), so it recorded the reopen against ${agentName} by the plain rule.` };
  }
  if (event === 'reopened' || event === 'taken_over') {
    const what = event === 'reopened' ? 'reopen' : 'take-over';
    const reason = decidedNot ? 'the review had already found it was not the agent\'s doing, or a person rejected the signal' : 'a take-over alone does not show the agent was at fault';
    return { signal: false, comment: `Tenure could not finish reviewing this ${what} (${why}). Nothing was recorded: ${reason}.` };
  }
  return null;
}

// REVIEWER_DAILY_CAP: a whole number of model calls per day, 0 or more. Anything else: the default.
export function capFrom(value, fallback = 50) {
  const v = String(value ?? '').trim();
  const n = Number(v);
  return v && Number.isInteger(n) && n >= 0 ? n : fallback;
}
