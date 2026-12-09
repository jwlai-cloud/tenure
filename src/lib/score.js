// Tenure scoring. Plain logic, no Forge imports, so it runs under `node --test`.

// Signal weights (PRD "How the score works"). Positive = good outcome.
export const WEIGHTS = {
  completed: 1, // work item done and not reopened
  merged_clean: 1, // PR merged with no changes requested
  changes_requested: -1,
  reopened: -1, // reopened within 14 days of Done
  taken_over: -1, // a person took the work over because the agent's work was not good enough
  build_failed: -1,
  reverted: -2,
};

export const LEVELS = ['Probation', 'Supervised', 'Trusted'];

// ponytail: thresholds are one site-wide constant. Per-project config when a team asks.
export const THRESHOLDS = { minSamples: 3, probationBelow: 0.6, trustedFrom: 0.9, trustedMinSamples: 5, window: 20 };

// Work types we treat as risky for gates (validator, check_autonomy).
export const RISKY = ['migration', 'deploy', 'security', 'infra', 'database'];
export const KNOWN_TYPES = [...RISKY, 'docs', 'tests', 'bugfix', 'feature', 'refactor'];

const norm = (s) => String(s ?? '').trim().toLowerCase();

// Work type = a risky label or component if there is one (labels are editable: adding "docs" to a
// migration must not make it safe), else the first known label, else first component, else first label,
// else "general".
export function workTypeOf({ labels = [], components = [] } = {}) {
  const ls = labels.map(norm).filter(Boolean);
  const cs = components.map(norm).filter(Boolean);
  return [...ls, ...cs].find((t) => RISKY.includes(t)) || ls.find((l) => KNOWN_TYPES.includes(l)) || cs[0] || ls[0] || 'general';
}

export const isRisky = (workType) => RISKY.includes(norm(workType));

// A completion counts only once it has stood for 14 days with no reopen or take-over of the same
// work item after it (ADR 0010). Until then it is pending; after a later failure it is void.
export const SETTLE_MS = 14 * 24 * 3600 * 1000;
// 'reopen_unreviewed' (S5): a reopen Tenure could not review. It has no weight, so it never counts against
// the agent, but the reopened work no longer counts as a clean completion either.
export const UNREVIEWED_REOPEN = 'reopen_unreviewed';
const VOIDS_COMPLETION = ['reopened', 'taken_over', UNREVIEWED_REOPEN];

export function completionState(s, signals, now) {
  const failedLater = s.issueKey && signals.some((x) => VOIDS_COMPLETION.includes(x.type) && x.issueKey === s.issueKey && String(x.at) > String(s.at));
  if (failedLater) return 'void';
  const at = Date.parse(s.at);
  return Number.isNaN(at) || now - at >= SETTLE_MS ? 'counted' : 'pending'; // no usable date: count it, never pending forever
}

// signals: [{ type, at, issueKey? }] -> record summary for one agent + work type.
export function score(signals = [], t = THRESHOLDS, now = Date.now()) {
  const pending = signals.filter((s) => s.type === 'completed' && completionState(s, signals, now) === 'pending').length;
  const recent = [...signals]
    .filter((s) => WEIGHTS[s.type] !== undefined)
    .filter((s) => s.type !== 'completed' || completionState(s, signals, now) === 'counted')
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))
    .slice(-t.window);
  let good = 0;
  let bad = 0;
  const counts = {};
  for (const s of recent) {
    counts[s.type] = (counts[s.type] ?? 0) + 1;
    const w = WEIGHTS[s.type];
    if (w > 0) good += w;
    else bad -= w;
  }
  const samples = recent.length;
  const rate = good + bad ? good / (good + bad) : null;
  let level;
  if (samples < t.minSamples) level = 'Supervised';
  else if (rate < t.probationBelow) level = 'Probation';
  else if (rate >= t.trustedFrom && samples >= t.trustedMinSamples) level = 'Trusted';
  else level = 'Supervised';
  return { level, samples, rate, counts, pending, enoughHistory: samples >= t.minSamples };
}

// One line a person reads, e.g. "2 of 5 migration jobs reverted. Probation."
export function summary(rec, workType) {
  const wait = rec.pending ? ` ${rec.pending} more finished, waiting out the 14-day check.` : '';
  if (!rec.enoughHistory) return `Not enough history on ${workType} work yet (${rec.samples} outcome${rec.samples === 1 ? '' : 's'}). Supervised by default.${wait}`;
  const c = rec.counts;
  const jobs = rec.samples;
  const bad = [
    c.reverted && `${c.reverted} reverted`,
    c.reopened && `${c.reopened} reopened`,
    c.changes_requested && `${c.changes_requested} sent back`,
    c.taken_over && `${c.taken_over} taken over`,
    c.build_failed && `${c.build_failed} broke the build`,
  ].filter(Boolean);
  const head = bad.length ? `${bad.join(', ')} of ${jobs} ${workType} outcomes` : `${jobs} clean ${workType} outcomes in a row`;
  return `${head}. ${rec.level}.${wait}`;
}

export const ACTIONS = ['open_pr', 'merge', 'migrate', 'deploy', 'complete'];

// check_autonomy rule (ADR 0002 layer 1). -> { decision: allowed | require_review | denied, reason }
export function decide(level, action, workType) {
  const risky = isRisky(workType);
  const a = norm(action);
  if (!ACTIONS.includes(a)) return { decision: 'require_review', reason: `Unknown action "${action}". Ask a human.` };
  if (level === 'Trusted') return { decision: 'allowed', reason: `Trusted on ${workType} work.` };
  if (level === 'Supervised') {
    if (risky && a !== 'open_pr') return { decision: 'require_review', reason: `Supervised on ${workType} work: a human must approve before you ${a}.` };
    return { decision: 'allowed', reason: `Supervised on ${workType} work; ${a} is allowed, a human reviews the result.` };
  }
  // Probation
  if (a === 'open_pr') return { decision: 'require_review', reason: `On probation for ${workType} work: open a draft PR for human review.` };
  if (risky) return { decision: 'denied', reason: `On probation for ${workType} work: you may not ${a}. Open a draft PR and hand it to a human.` };
  return { decision: 'require_review', reason: `On probation for ${workType} work: a human must approve before you ${a}.` };
}

// Workflow validator rule (ADR 0002 layer 2): block an agent on Probation moving risky work to Done.
export function blocksDone(level, workType) {
  return level === 'Probation' && isRisky(workType);
}

// Reopen signal: status moved out of a Done category within 14 days of the last Done.
export const REOPEN_WINDOW_MS = 14 * 24 * 3600 * 1000;
export function isReopen({ fromCategory, toCategory, doneAt, now }) {
  if (fromCategory !== 'done' || toCategory === 'done' || !doneAt) return false;
  return Date.parse(now) - Date.parse(doneAt) <= REOPEN_WINDOW_MS;
}

// A lead-approved level (from an Outcome Reviewer proposal) wins over the computed one,
// until a newer observed signal arrives after it. Then the numbers speak again.
// ponytail: "any newer signal clears it" is the simplest expiry. Add a hold period if leads ask.
export function effectiveLevel(computed, override, signals = [], now = Date.now()) {
  if (!override || !LEVELS.includes(override.level)) return { ...computed, computedLevel: computed.level };
  // Only outcomes observed in Jira, or agent-written ones a person approved, end an approved level. An
  // unapproved agent signal does not: otherwise an agent could clear a lead's decision on its own (S4). A completion ends it only once it
  // counts, i.e. from 14 days after it (ADR 0010).
  const effectiveAt = (x) => (x.type === 'completed' ? (completionState(x, signals, now) === 'counted' ? new Date(Date.parse(x.at) + SETTLE_MS).toISOString() : null) : String(x.at));
  const newer = signals.some((x) => WEIGHTS[x.type] !== undefined && (x.source !== 'agent' || x.approvedBy) && effectiveAt(x) !== null && effectiveAt(x) > String(override.at));
  if (newer) return { ...computed, computedLevel: computed.level };
  return { ...computed, level: override.level, computedLevel: computed.level, approvedBy: override.by ?? null };
}
