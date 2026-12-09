# Submission: production build and sharing link

Deadline: 22 Dec 2026, 12:00 PT.

## Production build

- `forge deploy -e production` built and deployed on 9 Dec 2026 (app version 2.0.0, from `main` at #56). Eligible for Runs on Atlassian.
- Not installed anywhere yet.
- After this PR merges, deploy production again from `main`. That gives production the `app.rovo` metadata, which `rovo:mcp` needs from 5 Jan 2027, during judging.
- Production has no Forge variables. `EVAL_TOKEN` is dev only, so the live-eval trigger answers "end" in production.

## What the user clicks to get the sharing link

Only the app owner can do this, in the developer console.

1. Open [developer.atlassian.com/console/myapps](https://developer.atlassian.com/console/myapps/) and choose **Tenure**.
2. Select **Distribution** in the left menu. Under **Distribution controls**, select **Edit**.
3. Choose **Sharing**: judges are outside our organization, so **Sharing within organization** would block them.
4. Fill in the app details and the security and privacy questions. Suggested answers, from the code:
   - **Personal data:** yes. Tenure stores Atlassian account IDs and display names of agents and approvers in Forge storage (the ledger, approvals, run records).
   - **Where data is stored:** Forge hosted storage only. No external servers, no `fetch` egress.
   - **Data leaves Atlassian:** no. Model calls go through Forge LLMs (Atlassian-hosted).
   - **Inbound:** an optional Bitbucket webhook (a static web trigger), signed with a per-repository secret.
   - **Retention:** Bitbucket delivery records 180 days, run traces 90 days, ledger until the app is uninstalled.
5. Under the Atlassian apps to install onto, select **Jira** only. Picking Confluence too would require both.
6. Select **Save changes**, then copy the **installation link**.
7. Put the link in the Devpost entry and in the README's step 1. Then test it on the second (empty) site (#11): install from the link as a site admin, and follow the README judge steps.

## Before submitting

- After the production deploy, open the Tenure page and one issue panel on a site with the production install, and check both render (#43).
- The MCP endpoint is the same URL for production. Production tool names have no `_development` suffix; check this on the first production install.
- Optional: update the Forge CLI (15.1.0 → 16.1.0) before the final deploy. The deploy warns that it is out of date.
