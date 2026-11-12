# 0007. One output per assignment: Rovo does the agent's work, Tenure only applies the rule

Date: 2026-11-12
Status: Accepted. Changes the test agent part of ADR 0005.

## Context

Since the spike (ADR 0005) we know Jira runs a Forge `rovo:agent` itself when a work item is assigned to it. The agent reads the work item, calls `check_autonomy` and writes its answer in the work item's Agents section.

Tenure's trigger also ran its own "test agent": a Sonnet 5 call wrote a plan as a comment, then the app moved the work item. So each assignment gave two outputs: a plan in the Agents section and another plan in the comments. The app's plan was never carried out. It was the only model call in the app, and it was for show (hub audit, `docs/agentic-architecture.md`).

## Decision

- Drop the app-side plan. No model call and no queue job on assignment.
- On assignment to any agent, Tenure posts **one comment**: the agent's level and record for this work type, the `check_autonomy` answer for finishing it, and whether the gate will block Done.
- For the Tenure Test Agent the same comment also says what happened, by rule:
  - `allowed`: Tenure moves the work item to Done.
  - otherwise: Tenure moves it to In Progress and leaves it for a person.
  The rule moves the item because Rovo agents started by Jira don't call write actions (ADR 0005).
- The agent's reasoning stays where Jira shows it: the Agents section.
- Model calls come back only where AI judges something: the Outcome Reviewer and the mission brief agent (#10, #22, #23), on the shared agent runtime (shared ADR 0008).

## Alternatives considered

- **Keep the app's plan, drop the comment.** The plan is still never carried out, and still duplicates Rovo.
- **Let Rovo move the work item.** Rovo agents started by Jira skip write actions.
- **Do nothing for the test agent.** The judge path needs a real Done outcome for the Trusted case, which feeds the reopen signal.

## Consequences

- One comment per assignment. The app makes no model calls until the agent runtime lands.
- The `tenure-jobs` queue and its consumer are removed. The agent runtime brings its own queue.
- The record card shows the last rule outcome instead of a plan.
