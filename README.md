# Tenure

Earned autonomy for AI teammates. Tenure keeps a track record for each AI agent per kind of work, gives it a level (Probation, Supervised or Trusted), and gates what it may do on that record. When an agent's work is reopened or taken over, an AI reviewer investigates and proposes what to record; a person approves.

- **Advises** in Rovo and over MCP: agents call `check_autonomy` before risky steps.
- **Blocks** in Jira: a workflow validator stops an agent on Probation from moving risky work to Done.
- **Learns** from what happens: when an agent's work is reopened or taken over, the **Outcome Reviewer** reads the work item, its history and comments, decides whether it was the agent's doing, and proposes a signal with citations. A project or Jira admin approves it on the record card; rules then recompute the level.

See `docs/PRD.md` and `docs/adr/` for the why.

## Try it (judge steps, about 3 minutes)

You need: a Jira Cloud site with Rovo, and Jira admin rights (for the demo project and the workflow gate).

1. **Install** Tenure on Jira from the sharing link in our Devpost entry.
2. **Load demo data.** Open **Apps → Tenure** and click **Load demo data**. Wait about 20 seconds. You get:
   - project **TNR** ("Tenure Demo") with three work items: a migration, a docs change and a tests change
   - history for **Tenure Test Agent**: Probation on migration work (2 of 5 reverted), Trusted on docs work (6 clean)
   - two more demo agents for comparison: **Cursor (demo)**, Trusted on migration, and **Copilot (demo)**, Supervised on tests
   - the **Tenure autonomy gate** on every transition into Done in the TNR workflow. The message ends with "Tenure gate added" or "already on". If it says anything else, add the gate by hand: project settings → Workflows → Edit → each transition into Done → Validate details → **Tenure autonomy gate** → Update workflow. On a team-managed project the path is space settings → Work types → a work type → Edit workflow.
   - If it says it could not find "Tenure Test Agent" as a Jira user, open Rovo once, pick Tenure Test Agent, and click Load demo data again. Running it twice is safe: history is replaced and three new work items are added.
3. **Assign the migration work item to Tenure Test Agent.** It shows in the assignee picker like a person.
   - Within a few seconds Tenure comments: the agent is on **Probation** for migration work, finishing is **denied**, and the gate is on. The work item moves to In Progress and waits for a person.
   - Open the **Tenure** panel (apps button under the title): the record card shows the level, the record and the last outcomes.
   - The work item's **Agents** section shows Jira's own run of the agent. It calls Tenure's `check_autonomy` and hands the work back.
4. **Try to move it to Done.** The gate blocks it: "Tenure: Tenure Test Agent is on Probation for migration work…". Reassign it to yourself, then move it to Done: now it goes through.
   - Taking the work over starts an **Outcome Review**. Open the Tenure panel after about 30 seconds (click **Refresh** if it was already open). In our runs it explained that you took over because the gate blocks this agent, and recorded nothing: not every take-over is the agent's fault. The reviewer is a model, so its wording and, rarely, its verdict can differ.
5. **Assign the docs work item to Tenure Test Agent.** It is **Trusted** for docs, so Tenure lets it finish: the work item moves to Done. The record card says "1 more finished, waiting out the 14-day check": a completion only counts once it has stood for 14 days without a reopen (ADR 0010).
6. **Reopen the docs work item with a reason.** First add a comment such as "Reopening: the Docker section still says Node 18." Then move it back to In Progress.
   - Tenure comments that it is reviewing the reopen. Open the **Tenure** panel (click **Refresh** if it was already open): the **Outcome review** shows each step the reviewer took (work item, history, comments, record), then **Approve record_outcome_signal?** with its evidence.
   - Click **Approve**. The timeline shows who approved, the change and the read-back, for example "1 reopened of 8 docs outcomes. Supervised." The docs record drops from Trusted to Supervised.
   - Without a comment, in our runs the reviewer said it could not see a cause and recorded nothing.
   - On assignment Tenure also prepares a **Mission brief**: an agent searches the work item, its comments, linked Confluence pages, similar work and past failures, and lists what the agent must know, each point cited. It shows in the Tenure panel after about 30 seconds, and through `get_mission_brief`.
7. **Ask the agent in Rovo Chat.** Open Rovo, pick **Tenure Test Agent**, and ask "Give me the mission brief for TNR-1" or "May you run the migration for TNR-1? Check your autonomy first." Use the key of your migration work item (the Load demo data message lists the keys).

### What runs where

- **Rules** decide levels, `check_autonomy` and the Done gate. No model makes those calls.
- **The Outcome Reviewer** is an agent on our shared Forge agent runtime (Claude Sonnet 5 through Forge LLMs). It reads work items only in the project it is reviewing, plus Tenure's agent records, which span projects. Every write the reviewer makes waits for a person, and each step is kept in an audit trail.
- **Cost:** a review takes about 30 seconds and costs about $0.03 to $0.09. The install has a daily cap of 50 model calls. Past it, or if a review fails, Tenure records a reopen by the plain rule and says so in a comment; a take-over is then not recorded. The panel shows the stopped review.

## Bitbucket pull requests (optional)

Tenure can also learn from pull requests: merged with no changes requested, changes requested, reverted, or a failed build after merge.

1. On **Apps → Tenure**, under **Bitbucket pull requests**, enter the repository as `workspace/repository` and click **Connect**. You need Jira admin rights.
2. In Bitbucket, open the repository → **Repository settings** → **Webhooks** → **Add webhook**. Paste the URL and secret Tenure shows. Triggers: Repository push; Pull request merged and changes requested; Build status created and updated.
3. Name the work item in the pull request's branch or title, for example `TNR-8-add-index`. The signal goes to the AI agent assigned to that work item.

Bitbucket can't block a merge from Tenure without a second app, so at merge time Tenure only advises (`check_autonomy`). The Jira Done gate still blocks.

## For outside agents (optional)

Tenure's tools are exposed over MCP at `https://mcp.atlassian.com/forge/47403e71-6558-40da-96bb-0002c29131d5`: `get_mission_brief`, `check_autonomy`, `report_run`, plus the reviewer's read tools `get_work_item_history` and `get_work_item_comments`. Every call runs with the signed-in user's Jira permissions.

1. A site admin turns on the tools: Atlassian Administration → Apps → Sites → your site → Connected apps → Tenure → expose tools via the external MCP endpoint. This is off by default and in Preview.
2. Add the endpoint to your MCP client and sign in when asked. For Claude Code, in `.mcp.json` at your project root:

   ```json
   { "mcpServers": { "tenure": { "type": "http", "url": "https://mcp.atlassian.com/forge/47403e71-6558-40da-96bb-0002c29131d5" } } }
   ```

   Tools from a non-production install carry the environment in their name, for example `check-autonomy_development`.
3. Give your agent `skill/skill.md`. It tells the agent to ask before risky steps and follow the answer.

Checked from Claude Code on 13 Nov 2026 against TNR-8 (a migration work item):

- `get_mission_brief` returned the goal, constraints, past failures and the agent-written brief.
- `check_autonomy` with `agentName: "Claude Code"` and `action: "merge"` returned `require_review`: Claude Code has no migration history, so it is Supervised by default.
- `report_run` returned `recorded: true`. It also stored a run record and posted a comment on TNR-8.

## Develop

Forge CLI 15 needs Node 22.23.4 or newer.

```bash
npm install
npm test
forge lint
forge deploy -e development
forge install --site <your-site>.atlassian.net -p Jira -e development            # first install
forge install --upgrade --site <your-site>.atlassian.net -p Jira -e development  # after a scope change
forge logs -e development --since 15m
```

- A scope change is a major version: add `--approve MAJOR_VERSION_RULE` to `forge deploy`, then upgrade the install.
- Each successful tool call (Rovo or MCP) writes one line to `forge logs`: `tool <name> <key> action=… agent=… -> <result>`. A failed call logs `action <module> failed`.

### If a page is blank after a deploy

Sometimes, after `forge deploy`, a Tenure page shows only Jira's title and a grey loading bar that stays for more than 30 seconds (#43). Cause unknown; 3 cases so far.

- **Try first:** make a small change in a file under `src/frontend/` (adding a comment line is enough; no need to commit it), deploy again, and reload the page. This worked in the one case we tried it (18 Nov). A plain redeploy of the same files worked once and failed once (12 Nov).
- **Ignore** `Cannot use 'import.meta' outside a module` in the console. It also shows on pages that render fine, and Tenure's bundles don't contain `import.meta`.
- **After the production deploy for the submission:** open the Tenure page and one issue panel, and check that both render.

## Evals

The Outcome Reviewer has 10 golden scenarios in `evals/scenarios.js`. Tools are replaced by fixtures, so evals never touch a site.

- **Replay** runs in `npm test`, free.
- **Live** runs each scenario against the real model. The `live-evals` web trigger queues a scenario, a queue consumer (300 s) runs it, and the hub script polls for the result. Each result, with its recording, is kept in Forge storage under `evals:status:<n>`. Tenure's own checks (`verify` in each scenario: the verdict, writes, the approved level) run live too.

  ```bash
  forge variables set -e development --encrypt EVAL_TOKEN <random>   # once
  forge webtrigger create -e development -s <site> -p Jira -f live-evals
  EVAL_TOKEN=<random> ../../scripts/live-evals.sh <web-trigger-url> 1   # from the hub's scripts
  ```

- Cost, measured: about **$0.05 to $0.08 per scenario**: $0.67, $0.52 and $0.50 for three runs of all 10 (12 Nov 2026). Ask before a live run.
- Live evals share the install's model-call counter with real reviews, so a full run can use up the reviewer's daily cap of 50. Run them on the dev site, not where judges test.
- Latest live pass rate: **8/10** (13 Nov 2026, verdict tool). One miss is answer wording; one hit Forge's token-per-minute limit. Details in `docs/PROGRESS.md`.

## Where things are

| Path | What |
|---|---|
| `manifest.yml` | Modules: Rovo agent, actions, `rovo:mcp`, issue panel, global page, workflow validator, trigger |
| `src/index.js` | Resolvers, the MCP/Rovo action handler, validator and trigger entry points |
| `src/tenure.js` | Record lookups, Jira signals, the test agent rule, the gate, the three tools |
| `src/lib/` | Plain logic with unit tests: scoring and levels, `check_autonomy` rule, mission brief, agent identity, workflow gate |
| `src/store.js` | The ledger in Forge storage |
| `src/atlassian.js` | Jira REST helpers |
| `src/prompts/prompt.md` | The Tenure Test Agent's prompt |
| `src/demo.js` | Load demo data |
| `src/frontend/` | UI Kit screens: record card panel, home page |
| `skill/skill.md` | Skill file for outside agents |
| `vendor/llm` | Copy of the shared `@codegeist/llm` wrapper around `@forge/llm` (edit it in the hub, not here) |
