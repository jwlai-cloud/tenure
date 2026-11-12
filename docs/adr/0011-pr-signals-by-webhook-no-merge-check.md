# 0011. PR signals arrive by a signed Bitbucket webhook; no merge check for the submission

Date: 2026-11-12
Status: Accepted (coordinator decision for the user, 2026-11-12). Changes ADR 0001's sensor and ADR 0002's third layer. Closes #6 as not planned.

## Context

ADR 0001 planned a `bitbucket:mergeCheck` as Tenure's sensor for PR outcomes, and ADR 0002 used it as the hard gate at merge. Provenance found that Bitbucket's workspace scopes can't be combined with site scopes in one Forge app (`MANIFEST_INVALID_RULE`, Provenance ADR 0006). So:

- Tenure can't call `requestBitbucket` and can't hold a merge check.
- A merge check needs a second Forge app on the workspace, with egress to Tenure, plus a Bitbucket Premium trial for Required checks.

## Decision

- **PR signals by webhook**, the same design as Provenance ADR 0006:
  - a static web trigger (`tenure-bitbucket-hook`) with an HMAC-SHA256 check of `X-Hub-Signature` against a per-repository secret in Forge secret storage;
  - the body must agree with the unsigned event key;
  - each signed delivery is handled once;
  - the work runs in the `tenure-jobs` queue, one job at a time.
- A repository writes only to the Jira projects a Jira admin connected it to, on Apps → Tenure.
- A PR belongs to the work item named in its source branch, then its title. The agent is that work item's AI assignee when Tenure first sees the PR.
- Signals by rule, each recorded once per PR:
  - `merged_clean`: merged with no changes requested;
  - `changes_requested`: once per reviewer;
  - `reverted`: a pushed commit "Revert … (pull request #N)" for a PR Tenure saw merged;
  - `build_failed`: a failed commit status on that PR's merge commit.
- **No merge check for the submission.** The merge layer stays advisory (`check_autonomy` through Rovo and MCP) plus the Jira Done gate. Blocking at merge is listed under "What's next".

## Alternatives considered

- **A second Forge app with the merge check.** It's the only way to block at merge, but it means two installs, egress (likely losing "Runs on Atlassian" for that app) and a Premium trial. That's too much for a judge's install.
- **Outcome Reviewer runs for PR failures.** It can't read the diff (no Bitbucket API), so a review would add cost without new evidence. PR events are recorded by rule; a reopen in Jira is still reviewed (ADR 0009).

## Known limits (after the security review)

- **Attribution** is by the work item's AI assignee, not the PR author: Bitbucket shows a person as the author of an agent-opened PR. Anyone who can open a PR in a connected repository can name a work item and send a signal to its agent. Only connect repositories whose contributors you trust.
- **Reverts** count only in Bitbucket's exact form, `Revert "Merged in <branch> (pull request #N)"`, pushed to the branch the PR was merged into, for a PR Tenure saw merged from that branch. The push event doesn't say who reverted, so anyone who can push to that branch can still write such a commit.
- A PR is linked to its agent the first time Tenure sees it **while its work item is assigned to an AI agent**. Earlier events are not stored.
- Job errors retry through the queue. A failed queue push releases the delivery key, so Bitbucket's retry gets through.

## Consequences

- Only events after the webhook is added are seen. Older PR history is not read.
- Payload field names are from memory of Bitbucket's docs. Every delivery logs its field names, so the first real delivery confirms them.
- A PR's agent is fixed when Tenure first sees it; a reassignment later does not move its signals.
