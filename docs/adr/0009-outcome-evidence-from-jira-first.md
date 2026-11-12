# 0009. Outcome evidence comes from Jira first; Bitbucket later for PR evidence

Date: 2026-11-12
Status: Accepted (decided by the coordinator session for the user, 2026-11-12). Narrows ADR 0001 for now.

## Context

The Outcome Reviewer (shared ADR 0008, issue #10) needs real outcomes to investigate. ADR 0001 planned to read PR outcomes through a Bitbucket merge check. Issue #21 asked which code host to read. Options:

- **A. GitHub, our own repos.** Real agent-written PRs with reviews exist today. But it needs an outside fetch to `api.github.com`, which loses "Runs on Atlassian" for Tenure, and a GitHub token the user must create and we must store.
- **B. Bitbucket.** Forge-native: no egress and no token. It needs a shared workspace linked to the org, which does not exist yet.
- **C. Jira only.** Reopen and take-over events, with the work item's text and history as evidence. Needs no setup and works on every judge's site.

## Decision

- **Now: C.** The first end-to-end run and the golden scenarios use Jira events only:
  - **reopened**: a work item an agent finished leaves Done.
  - **taken over**: a work item is reassigned from an agent to a person.
- The reviewer's read tools are `get_work_item`, `get_work_item_history`, `get_agent_record` and `list_past_failures`. It decides whether the outcome was the agent's doing, for example a scope change, a mistaken reopen, or a take-over that only happened because the gate blocks the agent.
- New signal type `taken_over` (weight −1), recorded only through the reviewer.
- **Later: B.** PR diff, CI, review and revert tools read Bitbucket, in the workspace the user is setting up for Provenance (due 25 Nov). ADR 0001's merge check design stands for that step.
- **Not A.** No GitHub egress and no GitHub token.

## Consequences

- Evidence is thinner than a PR diff: the reviewer sees who changed what and when, and the work item text, not the code. Its answers must say "could not confirm" when the history does not show a cause (golden scenario 10).
- The judge path needs nothing beyond Jira.
- Issue #22 stays open for the Bitbucket read tools.
- When the reviewer is wired to the trigger (#10), the trigger stops recording `reopened` by rule and starts a run instead, so a scope change no longer counts against the agent.
