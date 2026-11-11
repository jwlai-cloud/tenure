# 0004. Expose three MCP tools and an open-source skill.md

Date: 2026-11-11
Status: Accepted. Mission brief no longer includes linked decisions (shared ADR 0005).

## Context

Tenure aims at the "Best app with Atlassian MCP" bonus, which requires a Forge app exposing tools through the `rovo:mcp` module and welcomes open-source `skill.md` files. `rovo:mcp` maps up to 50 `action` modules to tools. External clients reach them at `https://mcp.atlassian.com/forge/<appId>` once an admin enables "Expose tools via external MCP endpoint". Tools run with the calling user's permissions. External access is Preview (since 5 Oct 2026).

## Decision

One `rovo:mcp` module with three `action` tools:

| Tool | Input | Output |
|---|---|---|
| `get_mission_brief` | work item key | goal, linked decisions, owners, constraints, past agent failures on this work type |
| `check_autonomy` | agent, work item key, intended action (`open_pr`, `merge`, `migrate`, `deploy`) | `allowed`, `require_review` or `denied`, with the reason and the agent's level |
| `report_run` | work item key, summary, PR link, tests run | ack; stores a run record |

Publish `skill.md` on GitHub: "Before risky actions on Jira-tracked work, call `check_autonomy` and follow the answer." Claude Code is the primary client in the demo.

The same `action` modules are attached to the Tenure Reviewer `rovo:agent`, so Rovo Chat and external agents use one implementation.

## Alternatives considered

- **One generic `query_tenure` tool.** Harder for an agent to use correctly, and a weaker demo.
- **`rovo:agentConnector`.** Wrong direction: it brings an outside agent into Jira. We want outside agents to call us.

## Consequences

- Setup steps must cover the admin toggle and the OAuth consent screen.
- `check_autonomy` is advisory by design. The hard blocks are in ADR 0002.
