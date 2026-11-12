# 0002. Gate agents in three layers: MCP check, Jira validator, Bitbucket merge check

Date: 2026-11-11
Status: Accepted. The merge-check layer is cut for the submission: superseded in part by ADR 0011.

## Context

The Grill review found a Jira-only gate guards the wrong door, because agents can merge without touching Jira status. Moving the gate to merge time ran into a plan limit:

- `bitbucket:mergeCheck` hard-blocks only when the check is marked **Required**. Required checks are **Bitbucket Premium only**. On Free and Standard the check only warns ([docs](https://support.atlassian.com/bitbucket-cloud/docs/set-up-and-use-custom-merge-checks/)).
- `jira:workflowValidator` (Preview) blocks a status change on any Jira site, including a judge's.

## Decision

Three layers, each with a clear job:

| Layer | Module | Blocks? | Where it works |
|---|---|---|---|
| Ask first | `rovo:mcp` tool `check_autonomy` | Advisory; the agent's `skill.md` tells it to obey | Any MCP client |
| Status gate | `jira:workflowValidator` | Yes, on the transition to Done | Every Jira site, including judges' |
| Merge gate | `bitbucket:mergeCheck` set to Required | Yes, on merge | Bitbucket Premium |

For the video we run the merge gate on a Bitbucket Premium trial workspace. The judge path uses the Jira validator and the built-in test agent, which need nothing extra.

## Alternatives considered

- **Merge gate only.** Judges without Premium would see only warnings. Fails ADR 0003 (shared).
- **Jira validator only.** Agents can merge without changing status. This is the hole the Grill review found.
- **Bitbucket branch permissions.** Static per user, not per work type or score, and not Forge.

## Consequences

- Pitch line: "advises in MCP, blocks in Jira everywhere, blocks at merge on Premium".
- The PRD's "Bitbucket merge check gate" is a Must for the video and a Should for judges.
- Need a Bitbucket Premium trial with enough days left to record the video in December.
