# Tenure PRD

Earned autonomy for AI teammates.

- **Category:** Apps for Software Teams
- **Bonus:** Best app with Atlassian MCP (also tick Agents)
- **Status:** Draft, 2026-11-11

## Pitch

Atlassian lets you assign Jira work to AI agents and logs what they did. Tenure decides how much each agent should be allowed to do next, based on what actually happened after it did it.

## Problem

Agents in Jira went GA at Team '26. Teams now hand work to Rovo agents, Copilot, Cursor and Claude Code. Nobody can answer "should this agent get the DB migration ticket?" from evidence. Trust lives in people's heads, so teams either block agents from everything or let them do too much and clean up after.

We run an autonomous agent SDLC ourselves. Our own revert and rework numbers go in the pitch as evidence.

## Users

- **Primary: engineering manager or tech lead** on a team that assigns Jira work to agents. Decides which work goes to which agent and owns the fallout.
- **Secondary: the agent itself.** External agents (Claude Code, Cursor) ask Tenure before risky actions.

## Goals

- Show each agent's track record for a kind of work at the moment someone assigns it.
- Block an agent on probation from merging risky work, at the merge, not at a Jira status.
- Let any MCP-capable agent ask "may I do this?" and get the context it needs before starting.
- Promote agents on a clean streak, with a human approving.

## Non-goals

- Code review. Rovo Dev does that.
- Blaming agents for incidents. Causation is too noisy; stretch goal at most.
- Supporting GitLab or GitHub in the hackathon build.

## How the score works

Signals we can attribute cleanly to one agent and one PR:

| Signal | Effect |
|---|---|
| PR merged with no changes requested | + |
| Review sent back for changes | − |
| Work item reopened within 14 days | − |
| Revert commit of the agent's PR | −− |
| Build fails after merge | − |

Score is kept per agent per **work type** (label or component, e.g. `migration`, `docs`, `tests`). Levels: **Probation**, **Supervised**, **Trusted**. Thresholds are configurable. Small samples show "not enough history" instead of a number.

## Core flow

1. Lead assigns a work item to an agent. The issue panel shows the agent's record for this work type and its level.
2. The agent calls `get_mission_brief` over MCP: goal, owners, constraints, past agent failures on similar work. (Decisions are left to Decision Drift Guard, shared ADR 0005.)
3. Before a risky step, the agent calls `check_autonomy`. On Probation the answer is "open a draft PR for human review".
4. If the agent opens a PR in a risky area anyway, the Bitbucket merge check blocks the merge and says why.
5. Outcomes flow back as signals. The score updates.
6. Weekly, the Tenure Reviewer agent proposes promotions and demotions. A human approves in Rovo Chat or the admin page.

## Scope

**Must (core, never cut)**
- Ledger of agent runs and signals, per agent per work type
- Issue panel record card
- Jira workflow validator gate (works on every judge site, ADR 0002)
- Bitbucket merge check gate, Required on a Premium trial workspace for the video (ADR 0002)
- MCP tools: `get_mission_brief`, `check_autonomy`, `report_run`, plus open-source `skill.md`
- Built-in Tenure test agent judges can assign work to (ADR 0003)
- Load demo data

**Should**
- Tenure Reviewer Rovo agent (promotion proposals, weekly review page in Confluence)

**Could**
- Teamwork Graph connector that writes agent runs into the graph
- Live trust board with Forge Realtime
- Incident signal

## Demo (under 5 minutes)

1. **0:00** Problem, with our own numbers.
2. **0:40** Assign a migration ticket to an agent. Record card: "2 of 5 migrations reverted. Probation."
3. **1:20** Claude Code connected to Tenure's MCP endpoint asks `check_autonomy`, gets told to open a draft, pulls the mission brief.
4. **2:20** Agent PR tries to merge. Merge check blocks it with the reason.
5. **3:00** Clean streak on docs work. Reviewer proposes promotion. Human approves.
6. **3:50** Judge path: assign two seeded tickets to the built-in test agent, see real outcomes and a real block.
7. **4:30** Who it's for, install link, `skill.md` on GitHub.

## Success criteria (for judging)

- A judge installs it, loads demo data, assigns a ticket to the test agent and sees the record card change, in under 5 minutes.
- The merge check blocks a real PR on our Bitbucket workspace in the video.
- Claude Code calls all three MCP tools live in the video.

## Risks and kill criteria

- **Biggest risk:** we cannot link a PR to the agent that wrote it and read its outcome. **Kill criterion:** if this is not working on our dev setup by 18 Nov, the squad joins Departure Kit.
- External MCP endpoint is Preview and needs an admin toggle. Document it; Rovo Studio path works without it.
- Bitbucket needs a separate Cloud workspace. Merge-check demo is optional for judges; the issue panel and test agent are not.

## Open questions

- Agent identity: Jira `User` has `appType: agent`. Confirm on the dev site that an assigned Rovo agent comes back that way (ADR 0001).
- Bitbucket: we need a shared workspace linked to the org (personal workspaces are not supported) on a Premium trial. Who owns setting it up?
- Where do signal thresholds live: per project or per site?
