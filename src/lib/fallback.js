// What Tenure does when a review ends without an answer (daily cap, budget, model or queue failure).
// Issue #8. Pure, so it is unit-tested; src/agent/index.js applies it after each step.
// `verdict` is the cause the reviewer recorded with record_verdict before it stopped, if any.
// -> null (nothing to do) or { voidCompletion: boolean, comment: string }
// A penalty needs a person (S5): when the review can't finish (daily cap, budget, model or queue failure),
// Tenure records nothing and says so. Recording by the plain rule would penalise the agent unreviewed, and
// would also end a lead's approved level.
export function fallbackFor(run, verdict = null) {
  if (!run || !['stopped', 'failed'].includes(run.status)) return null;
  const signalActions = (run.answer?.actions ?? []).filter((a) => a.tool === 'record_outcome_signal');
  if (signalActions.some((a) => a.ok)) return null; // the review already recorded it
  const { event } = run.input ?? {};
  if (event !== 'reopened' && event !== 'taken_over') return null;
  // The reviewer or a person already found it was not the agent's doing: don't void the completion either.
  const decidedNot = signalActions.some((a) => a.decision === 'rejected') || (verdict && verdict !== 'agent_fault');
  const voidCompletion = event === 'reopened' && !decidedNot;
  const why = aiOff() ? 'AI reviews are turned off on this site' : /daily cap/i.test(run.reason ?? '') ? "the reviewer's daily limit was reached" : 'the review could not finish';
  return { voidCompletion, comment: notRecorded(event, why, verdict, voidCompletion) };
}

// The comment when a review can't run or finish. Also used when it can't even start.
export function notRecorded(event, why, verdict = null, voidCompletion = event === 'reopened') {
  const what = event === 'taken_over' ? 'take-over' : 'reopen';
  const found = verdict ? ` Before it stopped, the reviewer's verdict was ${verdict}, but no person approved a signal.` : '';
  const voided = voidCompletion ? ' The reopened work no longer counts as a clean completion.' : '';
  return `Tenure could not finish reviewing this ${what} (${why}). Nothing was recorded against the agent: a penalty needs a review a person approves.${voided}${found}`;
}

// REVIEWER_DAILY_CAP: a whole number of model calls per day, 0 or more. Anything else: the default.
export function capFrom(value, fallback = 50) {
  const v = String(value ?? '').trim();
  const n = Number(v);
  return v && Number.isInteger(n) && n >= 0 ? n : fallback;
}

// "AI off" switch: the Forge variable TENURE_AI_OFF sets every model cap to 0 (reviews, briefs, live evals)
// with no code change. Runs then stop before any model call, and Tenure records nothing. It fails closed:
// any value except empty, false, 0, no or off turns AI off, so a typo can't leave it on.
export const aiOff = (env = process.env) => {
  const v = String(env.TENURE_AI_OFF ?? '').trim();
  return v !== '' && !/^(false|0|no|off)$/i.test(v);
};
export const dailyCap = (value, fallback, env = process.env) => (aiOff(env) ? 0 : capFrom(value, fallback));
