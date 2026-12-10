# Submission: production build and sharing link

Deadline: 22 Dec 2026, 12:00 PT.

## Production build

- `forge deploy -e production` built and deployed on 9 Dec 2026 (app version 2.0.0, from `main` at #56). The deploy output said the version is eligible for Runs on Atlassian.
- Not installed anywhere yet.
- After this PR merges, deploy production again from `main`. That gives production the `app.rovo` metadata, which `rovo:mcp` needs from 5 Jan 2027, during judging.
- `EVAL_TOKEN` is dev only, so the live-eval trigger answers "end" in production.

## Cost controls

Every judge site that installs Tenure bills its model calls to us. Three controls, from small to total:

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
3. Choose **Sharing**: judges are outside our organization, so **Sharing within organization** would block them.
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
