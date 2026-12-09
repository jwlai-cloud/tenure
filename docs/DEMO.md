# Demo video: the golden journey

One story, under 3 minutes of screen time:
- an agent with a bad record is refused Done by the Jira gate, and told no by Tenure over MCP;
- an agent's finished work is reopened, the Outcome Reviewer finds why and cites it, a lead approves, and the level drops.

Rules decide, AI proposes, people approve.

Checked on the dev site (one-atlas-vzzq, TNR) on 9 Dec 2026, including one paid rehearsal of steps 2, 5, 6 and 7 (TNR-20, TNR-24; $0.22).

## Before recording (off camera)

- Fresh demo: Apps → Tenure → **Load demo data**. Note the keys it prints: migration `TNR-M`, docs `TNR-D`.
- MCP turned on for the app (Admin → Apps → Connected apps → Tenure → Expose tools via external MCP endpoint), and Claude Code connected (`.mcp.json`, README "For outside agents").
- **Don't run live evals on recording day.** They share the install's daily model-call counter: after a full eval, the brief stopped with "daily cap of 25 model calls reached" (9 Dec).
- Add the **Tenure** panel to `TNR-M` and `TNR-D` once: apps button under the title → **Tenure**. Jira remembers it per work item.
- Assign `TNR-M` to Tenure Test Agent ahead of time. The Tenure comment, the move to In Progress and the mission brief are then already there. Assigning starts model runs (the brief, and Jira's own agent run), so do it in the paid rehearsal, not on camera.

## The journey

| # | Do | On screen | Checked |
|---|---|---|---|
| 1 | Open Apps → **Tenure**. | The trust table. **Tenure Test Agent**: migration **Probation** ("2 reverted of 5 migration outcomes"), docs **Trusted** ("6 clean docs outcomes in a row"). Cursor (demo) Trusted on migration, Copilot (demo) Supervised on tests. | Yes, 9 Dec (after Load demo data, word for word) |
| 2 | Open `TNR-M`. Open the **Tenure** panel. | Record card: Tenure Test Agent, Probation, recent outcomes (two reverts with notes: "Migration locked the orders table for 9 minutes; reverted.", "Dropped a column still read by billing; reverted."). **Mission brief** with cited points. Tenure's comment: Probation, finishing denied, gate on. | Yes, 9 Dec rehearsal (TNR-20): brief done in about 17 s for $0.05, with cited goal, constraints and both past failures. Since #72 the panel shows the cited bullets without the repeated summary (checked on TNR-20, 10 Dec). |
| 3 | In Claude Code: "Before you run the migration for `TNR-M`, check your autonomy." | Claude Code calls `check-autonomy`. The answer: **denied**, "On probation for migration work: you may not migrate. Open a draft PR and hand it to a human.", record "2 reverted of 5 migration outcomes. Probation." | Yes, 9 Dec, over MCP on TNR-8 (an app tool call, no model call in Tenure) |
| 4 | In Jira, move `TNR-M` (still assigned to the agent) to **Done**. | Red **Transition failed**: "Tenure: Tenure Test Agent is on Probation for migration work (2 reverted of 5 migration outcomes. Probation.) Reassign this work item to a person to close it." It stays In Progress. | Yes, 9 Dec, on TNR-8 |
| 5 | Open `TNR-D` (docs). Assign it to Tenure Test Agent. | It is Trusted for docs, so Tenure lets it finish: the item moves to **Done**. The record card says "1 more finished, waiting out the 14-day check". | Yes, 9 Dec rehearsal (TNR-24): Done within seconds; comment "Finishing this work item: allowed. Trusted on docs work." (since #72 it ends "(simulated run)"; not re-checked on the site). |
| 6 | Add a comment: "Reopening: the Docker section still says Node 18." Move `TNR-D` back to **In Progress**. | Tenure comments "Tenure is reviewing this reopen of Tenure Test Agent's work." After about 20 seconds, click **Refresh** in the panel: the **Outcome review** timeline (Started → looked at the work item, history, comments, record → **Approve record_outcome_signal?** with its evidence). The answer cites `TNR-D` and the reopening comment. | Yes, 9 Dec rehearsal (TNR-24): review ready to approve in about 20 s, verdict agent_fault, evidence quotes the comment. The timeline shows raw JSON arguments and the agent's account ID: zoom in on the Approve card. |
| 7 | Click **Approve**. | The timeline adds "Approved by <you>", the change and the read-back, "1 reopened of 7 docs outcomes. Supervised." (the reopened completion no longer counts, ADR 0010). If the reviewer also proposes a level change, approve it; the table shows the computed level either way. The record card's docs level goes **Trusted → Supervised**. | Yes, 9 Dec rehearsal: read-back "1 reopened of 7 docs outcomes. Supervised.", card Trusted → Supervised, an answer of 8 claims, each cited, and no extra level proposal. Review $0.13; with the two briefs, the rehearsal cost $0.22. |
| 8 | Back to Apps → **Tenure**. | The trust table now shows Tenure Test Agent **Supervised** on docs. Closing line: the record changed because a person approved what the AI found, by the rules. | Yes, 9 Dec rehearsal: docs Supervised, "1 reopened of 7 docs outcomes. Supervised." |

## Voice-over beats

- 1–2: an agent's record per kind of work, from real outcomes.
- 3–4: two enforcement points. Advice over MCP before the risky step, and a hard gate in the Jira workflow.
- 5–7: learning from outcomes. AI investigates and proposes, cites its evidence, and a lead approves. No silent writes.
- 8: autonomy is earned and can be lost.

## To do before recording

- Record from the production install on the second site once the sharing link works (SUBMISSION.md), so the panel header shows no `DEV` badge.
