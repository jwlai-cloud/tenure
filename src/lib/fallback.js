// What Tenure does when a review ends without an answer (daily cap, budget, model or queue failure).
// Issue #8. Pure, so it is unit-tested; src/agent/index.js applies it after each step.
// -> null (nothing to do) or { signal: boolean, comment: string }
export function fallbackFor(run) {
  if (!run || !['stopped', 'failed'].includes(run.status)) return null;
  if ((run.answer?.actions ?? []).some((a) => a.tool === 'record_outcome_signal' && a.ok)) return null; // the review already recorded it
  const { event, agentName = 'the agent' } = run.input ?? {};
  const why = /daily cap/i.test(run.reason ?? '') ? "the reviewer's daily limit was reached" : 'the review could not finish';
  if (event === 'reopened') {
    return { signal: true, comment: `Tenure could not review this reopen (${why}), so it recorded the reopen against ${agentName} by the plain rule.` };
  }
  if (event === 'taken_over') {
    return { signal: false, comment: `Tenure could not review this take-over (${why}). Nothing was recorded: a take-over alone does not show the agent was at fault.` };
  }
  return null;
}
