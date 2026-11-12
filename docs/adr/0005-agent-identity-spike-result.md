# 0005. Agent identity spike: a Forge Rovo agent is an assignable Jira user with appType agent

Date: 2026-11-12
Status: Accepted. Proven on the dev site (one-atlas-vzzq) on 2026-11-12. Closes the kill criterion in the PRD and the open question in ADR 0001.

## Context

ADR 0001 makes the Jira assignee the agent's identity. The PRD's kill criterion: assign a Jira work item to a Rovo agent and confirm the assignee comes back with `accountType: app` and `appType: agent`. The Forge docs do not say whether an agent declared in a Forge `rovo:agent` module can be assigned work, and there is no manifest flag for it.

## What we found

- Deploying a `rovo:agent` module ("Tenure Test Agent") creates a Jira account at once. It appears in the assignee picker with no Rovo Studio setup.
- `GET /rest/api/3/user/assignable/search?project=TNR` returns it as `accountType: app`, `appType: agent`.
- **The work item's `assignee` field has `accountType: app` but no `appType`.** `GET /rest/api/3/user?accountId=` has no `appType` either. Only `user/assignable/search` returns it.
- The `accountType` and `appType` filter parameters on `user/assignable/search` are ignored: a filtered call still returns people. `issueKey` plus `accountId` returns the one user with `appType`.
- `user/search?query=Tenure` finds the app's own user ("tenure", `accountType: app`, no `appType`), not the agent.
- The `avi:jira:assigned:issue` trigger fires on assignment.
- **Jira runs the Forge agent when it is assigned.** The work item's Agents section shows "Tenure Test Agent is waiting for review". The agent called our `check_autonomy` action (`action: migrate`), got `denied`, quoted the reason and prepared a draft for a human. It wrote a run report as text but did not call `report_run`, our only `CREATE` action. This matches the docs: agents started from automation don't call write actions.
- The Jira UI shows the assignee as "Tenure Test Agent with Junwei Lai". The agent is paired with the person who assigned it.

## Decision

- Keep ADR 0001: the agent is the assignee, when that user has `appType: agent`.
- To tell an agent from a person, call `user/assignable/search?issueKey=<key>&accountId=<id>` for any assignee with `accountType: app`. Cache `appType` per account in Forge storage (`meta:appType:<accountId>`).
- Find our own test agent's account by display name in `user/assignable/search?project=<key>`.
- Keep both test agent paths:
  - The app's trigger run is deterministic: it posts a plan, asks `check_autonomy` and moves the work item to Done when allowed.
  - Jira's own agent run shows the real Rovo path calling our tool.

## Consequences

- The Tenure squad continues. The kill criterion is met.
- Every assignment of an app account costs one extra REST call the first time.
- If Atlassian adds `appType` to the assignee field, the lookup becomes a no-op: `withAppType` skips it when `appType` is present.
- Each assignment to the test agent posts two sets of output (ours and Rovo's). Decide before the video whether to drop our plan comment and keep only the record comment and the Done move.
