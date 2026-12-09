# 0010. A completion counts after 14 days without a later failure; thresholds stay site-wide

Date: 2026-11-12
Status: Accepted. Closes the open questions in PROGRESS.md (issue #7).

## Context

Tenure recorded `completed` the moment an agent's work item reached Done. A reopen within 14 days then added a negative signal, but the completion still counted. So:

- one reopened work item scored as one success plus one failure;
- an agent could be promoted on work that had not proven itself yet.

The second open question was whether thresholds (minimum samples, Probation below 60%, Trusted from 90% with 5 samples, last 20 signals) should be set per project or per site.

## Decision

- **A completion counts only once it has stood for 14 days** with no `reopened`, `taken_over` or `reopen_unreviewed` signal for the same work item after it. (`reopen_unreviewed`, added 10 Dec 2026: a reopen Tenure could not review. It has no weight: it voids the completion but is no penalty.) Until then it is *pending*. After such a failure it is *void*, and only the failure counts.
- A reopen or take-over signal is dated at the event, not at the lead's approval, so work the agent re-finished meanwhile is not voided by it.
- A lead-approved level (ADR 0008) is not ended by a completion until that completion counts.
- Other failures on the same key (changes requested, build failed) count as failures but do not void the completion.
- This is computed when the record is read (`completionState` in `lib/score.js`). There is no scheduled job, and nothing is rewritten in storage.
- The record line says what is pending, for example "6 clean docs outcomes in a row. Trusted. 1 more finished, waiting out the 14-day check."
- A signal with no usable date counts at once, so nothing stays pending forever.
- **Thresholds stay one site-wide constant** (`THRESHOLDS` in `lib/score.js`). Per-project settings wait until a team asks: no user has needed them, and they add a settings page and storage per project.

## Alternatives considered

- **Count at Done, keep the reopen penalty (before).** Double counts reopened work and promotes early.
- **A scheduled trigger that confirms completions after 14 days.** Same result with one more module, more state and a job that can fail.
- **Per-project thresholds now.** More UI and storage for a question nobody has asked yet.

## Consequences

- Promotions are slower: Trusted needs completions at least 14 days old. The demo history is dated to fit.
- In the judge path, finishing the docs item shows "1 more finished, waiting out the 14-day check" instead of raising the count. Reopening it then voids that completion and records the reopen, after the reviewer's proposal is approved.
- If a reopen happens after 14 days, the completion has already counted and the reopen is not reviewed. The 14-day window (ADR 0001) is unchanged.
