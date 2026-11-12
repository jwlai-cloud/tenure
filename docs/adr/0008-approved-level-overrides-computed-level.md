# 0008. A lead-approved level overrides the computed level until the next signal

Date: 2026-11-12
Status: Accepted

## Context

Levels were computed only from signals (`lib/score.js`). The Outcome Reviewer (shared ADR 0008, issue #10) proposes level changes that a lead approves, for example "both reverts were spec problems, keep this agent Supervised". The PRD also wants promotions approved by a person. A computed-only level has nowhere to put that decision.

## Decision

- Each agent and work type can have one approved level, `{ level, reason, by, id, at }`, stored under its own key (`ovr:<agent>:<type>`) so it never races with signal writes.
- It is written only by the `propose_level_change` tool, which is a `write` tool, so the runtime's approval gate runs first.
- `record()` returns the override as `level` and keeps the numbers' answer as `computedLevel`.
- The override ends when a newer outcome **observed in Jira** arrives. From then on the computed level applies again. Signals written by an agent (`source: agent`) do not end it, so an agent cannot clear a lead's decision.
- `id` is the tool call's idempotency key. A retried call with the same key changes nothing.
- The gate and `check_autonomy` read `level`, so an approved change takes effect in both at once.

## Alternatives considered

- **Computed only.** A lead cannot correct a level after a misattributed failure.
- **Override forever.** A demoted agent could never recover by clean work without another approval.
- **Override for a fixed time.** More to configure, and time alone says nothing about new evidence.

## Consequences

- One clean signal after a demotion returns the agent to its computed level. If leads want a demotion to hold longer, add a minimum hold period.
- `by` holds the run ID. The agent runtime's run record holds the person who approved, because the tool contract gives tools no approver field.
