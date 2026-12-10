# Tenure PRD

Earned autonomy for AI teammates.

- **Category:** Apps for Software Teams
- **Bonus:** Best app with Atlassian MCP (also tick Agents)
- **Status:** Built; submission in progress (deadline 22 Dec 2026), updated 2026-12-10

## Pitch

Atlassian lets you assign Jira work to AI agents and logs what they did. Tenure decides how much each agent should be allowed to do next, based on what actually happened after it did it.

## Problem

Agents in Jira went GA at Team '26. Teams now hand work to Rovo agents, Copilot, Cursor and Claude Code. Nobody can answer "should this agent get the DB migration ticket?" from evidence. Trust lives in people's heads, so teams either block agents from everything or let them do too much and clean up after.

Built by a solo entrant who runs AI coding agents daily. The demo uses seeded demo data, not real incident numbers.

## Users

- **Primary: engineering manager or tech lead** on a team that assigns Jira work to agents. Decides which work goes to which agent and owns the fallout.
- **Secondary: the agent itself.** External agents (Claude Code, Cursor) ask Tenure before risky actions.

## Goals

- Show each agent's track record for a kind of work at the moment someone assigns it.
- Block an agent on Probation from finishing risky work, with a Jira workflow gate on the move to Done. At merge, Tenure only advises through `check_autonomy`; a merge block was cut (ADR 0011).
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
4. If the agent tries to finish risky work anyway, the Jira Done gate blocks it and says why. (At merge, Tenure only advises; a merge block is cut, ADR 0011.)
5. Outcomes flow back as signals: Jira reopens and take-overs, and PR events from Bitbucket. The score updates.
6. When finished work is reopened or taken over, the Outcome Reviewer investigates and proposes a signal and, if the record supports it, a level change. A project or Jira admin approves on the record card.

## Scope

Updated 2026-11-12 after the scope review (#19). Past winners did one thing well ("polish beats breadth", hub `docs/research/past-winners.md`), so anything that doesn't serve the demo moment is out.

**The demo moment:** an agent's migration broke production before. Now it is assigned another migration. Tenure shows its record, blocks it from closing the work, and when work is reopened an AI reviewer proposes what to record and a lead approves.

**Must (built)**
- Ledger of agent outcomes per agent per work type; completions count after 14 days without a later failure (ADR 0010)
- Issue panel record card, with the mission brief and outcome reviews
- Jira workflow validator gate (ADR 0002). Offered on company- and team-managed projects; Load demo data adds it automatically on the company-managed demo project, on team-managed projects it is added by hand
- Built-in Tenure Test Agent judges can assign work to (ADR 0003, ADR 0007)
- Outcome Reviewer agent: investigates reopens and take-overs, proposes signals and level changes, a lead approves (ADR 0009, shared ADR 0008)
- Mission brief agent: cited brief on assignment, served through `get_mission_brief` (#23)
- Rovo and MCP tools on the same definitions as the agents: `get_mission_brief`, `check_autonomy`, `report_run`, `get_work_item_history`, `get_work_item_comments`, plus `skill.md`
- Load demo data, safe on sites with existing projects (#12, #42; the clean-site install check is still to do)

**Should (built, optional for judges)**
- Bitbucket PR signals by signed webhook (ADR 0011)

**Cut for the submission ("What's next")**
- Bitbucket merge check: needs a second app and a Premium trial (ADR 0011, #6)
- Weekly review page in Confluence: needs a Confluence install and split storage; per-event level proposals already cover promotion
- Teamwork Graph connector, live trust board, incident signal: none is in the demo moment

## Demo (under 5 minutes)

The full script is in `docs/DEMO.md` (4:30). Outline:

1. **0:00** Hook: two of the agent's migrations were reverted, one locked the orders table (seeded demo data). Should it finish another one?
2. **0:10** Who it's for: engineering leads handing Jira work to AI agents. The trust table.
3. **0:30** The record card, Tenure's comment, and the cited mission brief on the migration item.
4. **1:00** Claude Code over Atlassian MCP asks `check_autonomy`: denied, because the assignee is on Probation.
5. **1:40** The Jira Done gate blocks the migration with the reason.
6. **2:05** The same agent, Trusted on docs, finishes a docs item. It's reopened with a comment; the Outcome Reviewer cites the comment and proposes a reopen.
7. **3:10** A lead approves; the docs level drops from Trusted to Supervised.
8. **3:35** Forge modules, the live eval result, and the install link.

## Success criteria (for judging)

- A judge installs it, loads demo data, assigns a ticket to the test agent and sees the record card change, in under 5 minutes.
- The Jira Done gate blocks a Probation agent's migration in the video.
- Claude Code calls `check_autonomy` and `get_mission_brief` live in the video (#5).

## Risks and kill criteria

- **Biggest risk (resolved):** linking a PR to the agent that wrote it and reading its outcome. Bitbucket PR signals work on the dev site since 13 Nov (ADR 0011), so the kill criterion was not triggered.
- External MCP endpoint was in Preview when checked (Nov 2026; re-check before submitting) and needs an admin toggle. Document it; Rovo Studio path works without it.
- Bitbucket PR signals need a workspace and a webhook. They are optional for judges; the issue panel, gate and test agent are not.

## Open questions

- Agent identity: Jira `User` has `appType: agent`. Confirm on the dev site that an assigned Rovo agent comes back that way (ADR 0001).
