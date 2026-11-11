# 0001. Attribute PRs to agents through the Jira assignee and Bitbucket merge check events

Date: 2026-11-11
Status: Accepted

## Context

The whole score depends on knowing which agent wrote which PR and what happened to it. The Grill review named this the biggest risk. Fact-check results:

- Jira marks agents clearly: the v3 `User` schema has `accountType: app` and `appType: agent` ("Rovo Agent Account").
- Jira has **no** REST read of PRs, builds or deployments by issue. Dev info endpoints are fetch-by-ID only, aimed at Connect and OAuth, and JRACLOUD-96045 says partners have no read path.
- `bitbucket:mergeCheck` fires on `on-code-pushed`, `on-reviewer-status-changed` and `on-merge`, with workspace, repo and PR IDs. Author, branch and commits come from Bitbucket REST (`read:pullrequest:bitbucket`).
- Teamwork Graph has "Jira work item links external commit/branch/build" and "Atlassian user created pull requests" relationships, but the read API is Preview and some objects say early access.

## Decision

1. **Agent identity** = the Jira assignee of the work item, when that user has `appType: agent`. Our built-in test agent is a `rovo:agent`, so it gets the same account type.
2. **PR to work item link** = the Jira key in the PR's source branch or title (the Jira convention every coding agent already follows).
3. **Sensor** = our own `bitbucket:mergeCheck` function. Every trigger records a PR event in the ledger, then fetches PR details from Bitbucket REST. Signals:
   - `on-reviewer-status-changed` with "changes requested": review sent back
   - `on-merge`: merged
   - a later commit on the target branch whose message starts with "Revert" and names the PR: reverted
4. **Jira signals** (work item reopened within 14 days) come from a Forge Jira issue-updated event trigger.
5. **Teamwork Graph** is read only to enrich the mission brief (goals, owners, decisions), never as the source of truth for scores.

## Alternatives considered

- **Jira dev info REST.** No query by issue, and not documented for Forge.
- **Teamwork Graph as the source of PR outcomes.** Preview, early-access pages, and failures that return HTTP 200 with an empty list. Too fragile to score on.
- **PR author as agent identity.** Unknown what Bitbucket shows as the author for agent PRs. The Jira assignee is certain.

## Consequences

- No outcome data without the merge check installed on a Bitbucket workspace. On a judge's site without Bitbucket, the built-in test agent writes outcomes straight to the ledger (ADR 0003, shared).
- The workspace must be a shared workspace linked to the org, with "Custom merge checks" enabled by a workspace admin. Personal workspaces are not supported.
- Week-1 spike: assign a Jira item to a Rovo agent on the dev site and confirm the assignee comes back with `appType: agent`.
