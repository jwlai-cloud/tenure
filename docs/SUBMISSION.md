# Submission: production build and sharing link

Deadline: 22 Dec 2026, 12:00 PT.

## Production build

- Production runs **2.4.0**, deployed from `main` (5b39d01) on 15 Dec 2026. `npm test` 96/96 and `forge lint` clean before the deploy. The deploy output says it is eligible for Runs on Atlassian.
- Production variables: `BRIEF_DAILY_CAP=8` and `REVIEWER_DAILY_CAP=20` (see Cost controls). No `EVAL_TOKEN`, so the live-eval trigger answers "end" in production. No `TENURE_AI_OFF`.
- Not installed on any site from production yet.
- Sharing is on (Distribution: Sharing, Jira only). The installation link is kept outside git, in `apps/SHARING-LINKS.md`. Paste it into Devpost from there, never into this repo.

## Devpost story (paste into the entry)

Solo entry: written as "I".

### Inspiration

Jira now lets teams assign work to AI agents. Assigning is easy. Deciding how much to trust an agent with the next piece of work is not: today that judgement lives in people's heads. I wanted the answer to come from evidence: what actually happened after the agent's last migration, its last docs change, its last test fix.

### What it does

Tenure keeps a track record for each AI agent per kind of work (migration, docs, tests…) and turns it into a level: **Probation**, **Supervised** or **Trusted**.

- **Advises:** agents ask `check_autonomy` before a risky step, in Rovo or over Atlassian's MCP endpoint, and get allowed, require_review or denied with the reason. When the work item is assigned to an AI agent, its record applies, so a caller can't borrow a better one.
- **Blocks:** a Jira workflow validator stops an agent on Probation from moving risky work to Done. Unassigning, handing the work to another agent, or changing labels doesn't open the gate. A person has to take the work over.
- **Learns:** when an agent's work is reopened or taken over, the **Outcome Reviewer**, an AI agent, reads the work item, its history and comments, and the agent's record. It decides whether it was the agent's doing and proposes what to record, with citations. A project or Jira admin approves it on the record card. Only then do the rules recompute the level.
- **Briefs:** on assignment, a mission brief agent lists what the agent must know first: constraints, owners, past failures on similar work. Each point is cited.
- **Outside agents:** Claude Code or Cursor can call Tenure's tools over MCP, and can earn or lose their own record through `report_run`: a completion counts when a person closes the work, and a penalty needs an approved review.

### How I built it

- **Forge, Jira only:** `jira:workflowValidator` (the gate), `jira:issuePanel` and `jira:globalPage` (the record card and trust table), `trigger` on Jira assignment and update events, `consumer` queues, a `scheduledTrigger` for retries, `webtrigger` for optional Bitbucket pull request signals, `rovo:agent` and `action` for Rovo, `rovo:mcp` for outside agents, and `llm` for Forge LLMs. Everything runs on Atlassian: the manifest declares no external egress, and model calls go through Forge LLMs. Outside agents reach it only through Atlassian's MCP endpoint.
- **Shared agent runtime:** the two AI agents run on a small agent runtime I built on Forge (queue-based steps, citations, an audit trail, daily caps). The model only proposes; rules decide, and nothing changes until a person clicks Approve.
- **Rules, not the model, set levels:** the scoring is plain, tested code. A completion counts only after 14 days without a reopen.
- **Testing:** 96 automated tests, including replays of 10 golden reviewer scenarios. A live eval runs the same 10 scenarios against the real model: **9/10** on 10 Dec 2026, for $0.84.

### Challenges I ran into

- Jira's assignee field doesn't say whether an account is an AI agent. I look it up through the assignable-user search, and cache a miss for only 10 minutes, so a new agent is picked up soon.
- Grounding: every claim must cite something a tool returned, so "I did not read HR-7" was always dropped. Tools now return the other projects' keys they skipped as citable `notRead` items.
- An independent review of my own code found ways around the gate and around `check_autonomy` (labels, unassigning, borrowed names). I closed them before submitting.
- Keeping cost bounded on judges' sites: per-site daily caps, and a kill switch.

### Accomplishments that I'm proud of

- A hard gate inside the Jira workflow, plus advice over MCP, from the same record.
- An AI reviewer that proposes, cites its evidence, and can't change anything on its own.
- No penalty without a review: past the daily cap, or if a review fails, Tenure records nothing and says so.

### What I learned

- Agents are most useful when they're boxed in by rules and approvals, not when they decide.
- Citations have to be designed into the tools, not asked for in the prompt.

### What's next

- Require the reviewer's verdict before any signal, structurally (#76).
- A pending-approval item for reviews that hit the daily cap.
- A merge check in Bitbucket (cut for now, ADR 0011).

### Forge and bonus requirements (put in the entry)

- **Forge technology:** a Forge app on Jira, eligible for Runs on Atlassian, using the modules listed under "How I built it".
- **Best app with Atlassian MCP:** `check_autonomy`, `get_mission_brief`, `report_run`, `get_work_item_history` and `get_work_item_comments` are exposed through `rovo:mcp`. The video shows Claude Code calling `check_autonomy` live.
- **Agents:** the Outcome Reviewer and the mission brief agent run on Forge LLMs. The Tenure Test Agent is a `rovo:agent` judges can assign work to.

### Judge setup (short version; full steps in README "Try it")

1. Install Tenure on a Jira Cloud site with Rovo, from the installation link in this entry. You need Jira admin rights.
2. Open Rovo once and pick **Tenure Test Agent**. This creates its Jira account.
3. Apps → **Tenure** → **Load demo data** (about 20 seconds).
4. Assign the migration work item to Tenure Test Agent: it's on Probation, and moving it to Done is blocked.
5. Assign the docs work item: it's Trusted and finishes. Reopen it with a comment, wait for the Outcome review in the Tenure panel, and click **Approve**. The level drops from Trusted to Supervised.
6. Optional: an org admin turns on **Expose tools via external MCP endpoint**, then any MCP client can call `check_autonomy`.

Each site gets at most 20 AI model calls a day, which is enough for one walk-through.

## Cost controls

Every judge site that installs Tenure bills its model calls to me. Three controls, from small to total:

1. **Production caps (set 10 Dec 2026, production 2.3.0):** at most **20 model calls per site per day**.

   ```bash
   forge variables set -e production BRIEF_DAILY_CAP 8
   forge variables set -e production REVIEWER_DAILY_CAP 20
   forge deploy -e production
   ```

   - Caps count model calls, not runs. Each install has one counter per day (UTC), shared by briefs and reviews. The cap is checked on every model call: a brief's call goes ahead while the day's total is under 8, a review's while it's under 20. A run can stop part-way. So **20 is the daily total**; the two caps don't add up.
   - Why 8/20: one README walk-through is typically about 15 of the 20 calls. The migration brief is about 3 (total 3). The take-over review is about 6 (total 9). The docs brief stops at the cap, since the total is past 8; the panel says the brief could not be prepared, and the agent gets the rule-built brief. The reopen review is about 6 (total 15).
   - The margin is small. Budgets allow up to 6 calls per brief and 8 per review, so the worst case is about 22. Retries and reruns also count, for example running Load demo data again or reassigning. If the cap is hit, the reopen review records nothing and says so.
   - A brief is about 3 model calls, a review 5–8. Measured on 9 Dec: about $0.05 per brief and $0.13 per review, roughly $0.015–0.02 per call. At most about **$0.30–0.40 per site per day**.
   - Past a cap, Tenure records nothing and says so in a comment (S5). The rules, the record and the gate keep working.
   - Variables apply only after a deploy.

2. **Kill switch for every site (AI off):** stops all model calls on every production install, with no code change:

   ```bash
   forge variables set -e production TENURE_AI_OFF true
   forge deploy -e production
   ```

   - Every cap becomes 0: reviews, briefs and live evals. Runs stop before any model call.
   - The rules still work: the record, `check_autonomy` and the Done gate.
   - Reopens and take-overs get a comment, "AI reviews are turned off on this site", and nothing is recorded.
   - To turn it back on: `forge variables unset -e production TENURE_AI_OFF`, then deploy.

3. **Stop new installs (last resort):** in the developer console, set Distribution back to **Not sharing**. The sharing link should then stop working for new installs; existing installs should keep running, so use the kill switch for them (not checked here). During judging this also locks out judges who haven't installed yet.

## What the user clicks to get the sharing link

Only the app owner can do this, in the developer console.

1. Open [developer.atlassian.com/console/myapps](https://developer.atlassian.com/console/myapps/) and choose **Tenure**.
2. Select **Distribution** in the left menu. Under **Distribution controls**, select **Edit**.
3. Choose **Sharing**: judges are outside my organization, so **Sharing within organization** would block them. (Done: Sharing, Jira only.)
4. Fill in the app details and the security and privacy questions. Suggested answers, from the code:
   - **Personal data:** yes, about Jira users and Bitbucket users. Stored in Forge storage:
     - Atlassian account IDs and display names of agents, approvers and assignees.
     - Free text from Jira that the agents read: summaries, descriptions and comments, in run message histories. Also the agents' answers.
     - Ledger signals with notes, evidence and who approved them, plus approval and rejection reasons (up to 500 characters).
     - Bitbucket pull request records: author, branch, URL, and the work item key taken from the title.
   - **Where data is stored:** Forge hosted storage only. The manifest declares no external egress.
   - **Data leaves Atlassian:** no. Model calls go through Forge LLMs (Atlassian-hosted).
   - **Inbound:** an optional Bitbucket webhook (a static web trigger), signed with a per-repository secret.
   - **Retention:**
     - Ledger, run records and run message histories: until the app is uninstalled.
     - Run trace events: 90 days.
     - Bitbucket pull request records: 180 days. Delivery dedupe keys: 30 days.
5. Under the Atlassian apps to install onto, select **Jira** only. Picking Confluence too would require both.
6. Select **Save changes**, then copy the **installation link**.
7. Put the link in the Devpost entry and in the README's step 1. Then test it on the second (empty) site (#11): install from the link as a site admin, and follow the README judge steps.

## Before submitting

- After the production deploy, open the Tenure page and one issue panel on a site with the production install, and check both render (#43).
- The MCP endpoint is the same URL for production. Production tool names have no `_development` suffix; check this on the first production install.
- Optional: update the Forge CLI (15.1.0 → 16.1.0) before the final deploy. The deploy warns that it is out of date.
