# Tenure

Earned autonomy for AI teammates. Tenure keeps a track record for each AI agent per kind of work, gives it a level (Probation, Supervised or Trusted), and gates what it may do on that record. When an agent's work is reopened or taken over, an AI reviewer investigates and proposes what to record; a person approves.

- **Advises** in Rovo and over MCP: agents call `check_autonomy` before risky steps.
- **Blocks** in Jira: a workflow validator stops an agent on Probation from moving risky work to Done.
- **Learns** from what happens: when an agent's work is reopened or taken over, the **Outcome Reviewer** reads the work item, its history and comments, decides whether it was the agent's doing, and proposes a signal with citations. A project or Jira admin approves it on the record card; rules then recompute the level.

See `docs/PRD.md` and `docs/adr/` for the why.

## Try it (judge steps, about 5 minutes)

You need a Jira Cloud site with Rovo and Jira admin rights (for the demo project and the workflow gate). The site can be empty. Each step says what you should see.

1. **Install** Tenure on Jira from the sharing link in our Devpost entry.
   - **Expect:** Apps → **Tenure** opens a page with a **Load demo data** button and an empty table.
2. **Open Rovo once** and pick **Tenure Test Agent** from the agents list. This creates the agent's Jira account.
   - **Expect:** Tenure Test Agent shows in Rovo's agent list, and in a work item's assignee picker.
   - If it isn't in the assignee picker, an admin turns on its Work item surface: Rovo → Browse agents → Tenure Test Agent → ⋯ → Edit agent → Surfaces → **Work item**. Also check admin.atlassian.com → AI and Rovo → Agents. New Forge agents only become assignable once this is on.
   - Without it, Load demo data still works: it seeds the history under the agent's name and says what to turn on. The trust table and `check_autonomy` (agentName "Tenure Test Agent") work, but assigning and the Done gate (steps 4–7) don't.
3. **Load demo data.** On Apps → Tenure, click **Load demo data** and wait about 20 seconds.
   - **Expect:** a message ending "Done. Created TNR-1 (migration), TNR-2 (docs), TNR-3 (tests). Tenure gate added to the Done transition. Assign the work items to Tenure Test Agent." The keys may differ. On a second run it says the gate is "already on".
   - **Expect:** the table lists **Tenure Test Agent**: **Probation** on migration (2 reverted of 5), **Trusted** on docs (6 clean). It also lists **Cursor (demo)** (Trusted, migration) and **Copilot (demo)** (Supervised, tests).
   - The project is **TNR** ("Tenure Demo"). If TNR is taken by another project, Tenure uses TNRD, TNR2 or TNR3. It only reuses a project named exactly "Tenure Demo" (or "Tenure Demo (KEY)"). Running it twice is safe: the history is replaced and three new work items are added.
   - If the message says it could not find "Tenure Test Agent", do step 2, then click again.
   - If it says the gate could not be added, that the workflow is shared with other projects, or that no transition into Done was found, add the gate by hand: project settings → Workflows → Edit → each transition into Done → Validate details → **Tenure autonomy gate** → Update workflow.
4. **Assign the migration work item to Tenure Test Agent.** It shows in the assignee picker like a person.
   - **About the test agent:** Tenure Test Agent does no real work. When you assign it, Tenure runs a short simulated run on its behalf: it applies the autonomy rule and usually moves the item, to Done if allowed, otherwise to In Progress for a person. Its comments say "(simulated run)". This is separate from Rovo's own agent run in the work item's Agents section. Real outcomes come from what happens next: reopens, take-overs and reviews.
   - **Expect, within a few seconds:** a Tenure comment saying the agent is on **Probation** for migration work, that finishing is **denied**, and that the gate is on.
   - **Expect:** the work item moves to In Progress.
   - **Expect:** the **Tenure** panel shows the record card: level, record, last outcomes. The first time on each work item, add it from the apps button under the title → **Tenure**.
   - **Expect, after about 30 seconds:** a **Mission brief** in the panel. In our runs it gave the goal, the constraints and the two seeded migration failures, each point cited; a model writes it, so the wording differs. If it shows "The brief could not be prepared", the agent still gets the rule-built brief. Click **Refresh** if the panel was already open.
   - **Expect:** the work item's **Agents** section shows Jira's own run of the agent. It calls `check_autonomy` and hands the work back.
5. **Try to move it to Done.**
   - **Expect:** the move is blocked with "Tenure: Tenure Test Agent is on Probation for migration work…".
   - Reassign it to yourself and move it to Done. **Expect:** it goes through.
   - **Expect, after about 30 seconds:** the panel shows an **Outcome review** of the take-over. In our runs it explained that you took over because the gate blocks this agent, and recorded nothing. The reviewer is a model, so its wording can differ.
6. **Assign the docs work item to Tenure Test Agent.**
   - **Expect:** it moves to Done, since the agent is **Trusted** for docs.
   - **Expect:** the record card says "1 more finished, waiting out the 14-day check". A completion counts only after 14 days without a reopen (ADR 0010).
7. **Reopen the docs work item with a reason.** Add a comment such as "Reopening: the Docker section still says Node 18.", then move it back to In Progress.
   - **Expect:** a Tenure comment saying it is reviewing the reopen.
   - **Expect, after about 30 seconds:** the panel's **Outcome review** lists each step: work item, history, comments, record. It ends with **Approve record_outcome_signal?** and its evidence.
   - Click **Approve**. **Expect:** the timeline shows who approved, the change and the read-back, e.g. "1 reopened of 7 docs outcomes. Supervised." The docs level drops from Trusted to Supervised.
8. **Ask the agent in Rovo Chat.** Pick **Tenure Test Agent** and ask "May you run the migration for TNR-1? Check your autonomy first." Use your migration work item's key.
   - **Expect:** it answers that it may not, quoting Probation, and offers a draft for a person to review.
9. **Ask Tenure from an outside agent over MCP (optional).** Tenure's MCP tools are off by default, even on sites with Rovo.
   - An org admin turns them on in the app's settings: **Admin → Apps → Connected apps → Tenure → Expose tools via external MCP endpoint**.
   - Add the endpoint to your MCP client and sign in when asked. The config for Claude Code is under "For outside agents" below.
   - Ask your agent to call Tenure's `check_autonomy` tool (listed as `check-autonomy`, with a suffix such as `_development` on a non-production install) for the migration work item, with `agentName` "Claude Code" and action `merge`.
   - **Expect:** `require_review`, "Supervised on migration work: a human must approve before you merge." Claude Code has no migration history, so it starts Supervised. This is the migration item you took over in step 5, so it's assigned to you.
   - If the item were still assigned to Tenure Test Agent, the answer would be `denied` either way: the assignee's record applies, whether or not you pass `agentName` (the demo video uses this, DEMO.md step 3).

### What runs where

- **Rules** decide levels, `check_autonomy` and the Done gate. No model makes those calls.
- **The Outcome Reviewer** is an agent on our shared Forge agent runtime (Claude Sonnet 5 through Forge LLMs). It reads work items only in the project it is reviewing, plus Tenure's agent records, which span projects. Every write the reviewer makes waits for a person, and each step is kept in an audit trail.
- **AI off:** the Forge variable `TENURE_AI_OFF=true` sets every model cap to 0 (no code change; see `docs/SUBMISSION.md`). The rules, the record and the gate keep working.
- **Cost:** a review takes about 20–30 seconds and costs about $0.05 to $0.13 (measured 9 Dec). Each install has one daily counter of model calls, shared by briefs and reviews. Briefs stop at 25 and reviews at 50 by default. Production allows at most 20 model calls per site per day (briefs up to 8), enough for one judge walk-through. Cost controls, including the kill switch, are in `docs/SUBMISSION.md`. Past it, or if a review fails, Tenure records nothing and says so in a comment: a penalty needs a review a person approves. The panel shows the stopped review.

## Bitbucket pull requests (optional)

Tenure can also learn from pull requests: merged with no changes requested, changes requested, reverted, or a failed build after merge.

1. On **Apps → Tenure**, under **Bitbucket pull requests**, enter the repository as `workspace/repository` and click **Connect**. You need Jira admin rights.
2. In Bitbucket, open the repository → **Repository settings** → **Webhooks** → **Add webhook**. Paste the URL and secret Tenure shows. Triggers: Repository push; Pull request merged and changes requested; Build status created and updated.
3. Name the work item in the pull request's branch or title, for example `TNR-8-add-index`. The signal goes to the AI agent assigned to that work item.

Bitbucket can't block a merge from Tenure without a second app, so at merge time Tenure only advises (`check_autonomy`). The Jira Done gate still blocks.

## For outside agents (optional)

Tenure's tools are exposed over MCP at `https://mcp.atlassian.com/forge/47403e71-6558-40da-96bb-0002c29131d5`: `get_mission_brief`, `check_autonomy`, `report_run`, plus the reviewer's read tools `get_work_item_history` and `get_work_item_comments`. Every call runs with the signed-in user's Jira permissions.

1. An org admin turns on the MCP tools in the app's settings: Admin → Apps → Connected apps → Tenure → expose tools via the external MCP endpoint. This is off by default and in Preview.
2. Add the endpoint to your MCP client and sign in when asked. For Claude Code, in `.mcp.json` at your project root:

   ```json
   { "mcpServers": { "tenure": { "type": "http", "url": "https://mcp.atlassian.com/forge/47403e71-6558-40da-96bb-0002c29131d5" } } }
   ```

   Tools from a non-production install carry the environment in their name, for example `check-autonomy_development`.
3. Give your agent `skill/skill.md`. It tells the agent to ask before risky steps and follow the answer.
4. Outside agents earn a record too: when an agent passes `agentName` to `report_run` and a person later closes the work item, the completion counts toward that agent's record (after 14 days). A reopen within 14 days is reviewed against it. The record is advisory: the Done gate reads the real assignee. Each report credits one Done. The name is the caller's claim, so anyone who can comment could report under another agent's name, but a penalty still needs a lead to approve the review.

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

- Cost, measured: about **$0.05 to $0.13 per scenario** (about $0.084 on average on 10 Dec): $0.67, $0.52 and $0.50 for three runs of all 10 (12 Nov 2026). Ask before a live run.
- Live evals share the install's model-call counter with real reviews, so a full run can use up the reviewer's default daily cap of 50 (20 in production). Run them on the dev site, not where judges test.
- Latest live pass rate: **9/10** (10 Dec 2026, $0.84, after the Fable fixes). The miss: the reviewer skipped `record_verdict` once (#76). Details in `docs/PROGRESS.md`.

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
