# Tenure demo video: shot-by-shot script

**Target runtime: 4:30** (hard limit 5:00; judges stop watching at 5:00). Upload as a public YouTube video. Use no third-party music and no trademarks other than the Atlassian products the app runs in.

**Story:** an AI agent with a bad migration record is told no over MCP and blocked at Done by the Jira workflow gate. Then an agent's finished docs work is reopened, the Outcome Reviewer finds why and cites it, a lead approves, and the agent's level drops.

**One line to remember:** rules decide, AI proposes, people approve.

The narration is in full sentences, at about 150 words a minute. It is about 530 words in all (about 3:30 spoken), which leaves room for the held shots and the clicks.

## Before recording

**Install and site**
- Record on **one-atlas-vzzq** with the **production** install (no `DEV` badge on the panel). Decided 15 Dec: the development install there was removed and production 2.4.0 installed in its place (project TNR). There's no separate rehearsal install any more, so every run spends production caps.
- Production caps are `BRIEF_DAILY_CAP=8` and `REVIEWER_DAILY_CAP=20`, with no `TENURE_AI_OFF` (`docs/SUBMISSION.md`, Cost controls). The video's take uses about 12 model calls (migration brief about 3, docs brief about 3, reopen review about 6). It has no take-over review, unlike the README walk-through (about 15). That's one take per day at these caps. The coordinator raises `REVIEWER_DAILY_CAP` (and `BRIEF_DAILY_CAP`) for production right before recording, deploys, and lowers them again afterwards.
- **Don't run live evals on recording day.** They share the install's daily model-call counter.

**Data**
- First time on a new install: make sure **Tenure Test Agent** shows in a work item's assignee picker. If it doesn't, an admin opens Rovo → Browse agents → Tenure Test Agent → ⋯ → Edit agent → Surfaces, turns on **Work item**, and checks admin.atlassian.com → AI and Rovo → Agents. Then click Load demo data again, so the history goes to the agent's real account. Shots 3–8 need it assignable. (On 15 Dec it wasn't, on the production install; see PROGRESS.)
- Switching installs on a site: remove the old environment's "Tenure autonomy gate" from the TNR workflow's Done transition, or every Done fails with "couldn't find validator tenure-gate". Done for the development gate on 15 Dec.
- Apps → Tenure → **Load demo data** on the recording site (Jira admin). Note the keys it prints: the migration item is `TNR-M` below, the docs item `TNR-D`.
- Add the **Tenure** panel to `TNR-M` and `TNR-D` once: apps button under the title → **Tenure**.
- Assign `TNR-M` to **Tenure Test Agent** before recording. This starts model runs (the mission brief, and Jira's own agent run), and the brief takes about 20 seconds. On camera, show the result.

**MCP for shot 4**
- An org admin has turned on **Expose tools via external MCP endpoint** for the **production** install (admin.atlassian.com → Apps → Sites → one-atlas-vzzq → Connected apps → Tenure). The setting on the old development install doesn't carry over.
- Claude Code is connected to `https://mcp.atlassian.com/forge/47403e71-6558-40da-96bb-0002c29131d5` and signed in. Tool names have a suffix on non-production installs (`check-autonomy_development`); check the production names once before recording.

**Clips**
- Record each beat as its own clip: the Jira browser at 1920×1080 with 125% zoom, the Claude Code terminal with a large font, and one architecture diagram (from the submission diagrams).
- Cut the two waits marked ✂ below.

## Shot list

| # | Time | On screen | Click path | Voice-over |
|---|---|---|---|---|
| 1 | 0:00–0:10 | **Hook.** `TNR-M`'s Tenure panel, zoomed on the record card (the name, the Probation lozenge and the summary line "2 reverted of 5 migration outcomes. Probation."), then the recent outcomes "Reverted · TNR-104 Dropped a column still read by billing; reverted." and "Reverted · TNR-102 Migration locked the orders table for 9 minutes; reverted." Lower third: **Tenure: earned autonomy for AI teammates**. | None (pre-opened). | "Two of this AI agent's migrations were reverted. One locked the orders table for nine minutes. Now it has another. Should it finish it?" |
| 2 | 0:10–0:35 | **Who it's for.** Apps → **Tenure**: the trust table. Tenure Test Agent is Probation on migration and Trusted on docs; Cursor (demo) and Copilot (demo) are below. | Apps → Tenure. | "Tenure is a Forge app for Jira, made for engineering leads who hand work to AI agents: Rovo agents, Claude Code, Cursor. Today, trust in those agents lives in people's heads. Tenure keeps each agent's record for each kind of work, from what actually happened afterwards, and turns it into a level: Probation, Supervised or Trusted." |
| 3 | 0:35–1:05 | **Record and brief.** `TNR-M`: Tenure's comment ("Tenure: Tenure Test Agent is Probation on migration work. … Finishing this work item: denied. … The Tenure gate will block moving this work item to Done while it stays assigned to this agent."). Then the panel's **Mission brief** bullets: the goal, "must run online with no table lock", and the two past failures, each with its source in brackets. | Scroll from the comment to the panel. | "When the migration is assigned, Tenure reacts within seconds. It comments with the agent's level and what it may do: on Probation, it may not finish this work. In the panel, a mission brief agent has gathered what the agent must know first: the constraints, and the two past migration failures, each claim cited to where it came from." |
| 4 | 1:05–1:40 | **MCP bonus.** The Claude Code terminal. Prompt: "Before you run the migration for TNR-M, check your autonomy with Tenure." The tool call `check-autonomy` (server: Tenure) and its answer: **denied**, "On probation for migration work: you may not migrate. Open a draft PR and hand it to a human. (The work item is assigned to Tenure Test Agent, so Tenure applies its record.)" Caption: **Atlassian MCP: Claude Code calls Tenure's Forge `rovo:mcp` tools**. | Type the prompt, press Enter, let the answer print. Hold 3 s on "denied". | "Tenure's rules are also tools, served over Atlassian's MCP endpoint, so any agent can ask before a risky step. Here Claude Code asks whether it may run the migration. The answer is denied. Claude Code has no bad history itself, but this work item is assigned to the agent on Probation, and Tenure applies the stricter record. The skill file tells it to follow the answer, so it opens a draft for a person instead." |
| 5 | 1:40–2:05 | **The gate (held shot).** `TNR-M`: status → **Done**. A red **Transition failed** banner: "Tenure: Tenure Test Agent is on Probation for migration work (2 reverted of 5 migration outcomes. Probation.) Reassign this work item to a person to close it." The status stays In Progress. | Status button → Done. Hold 3 s on the banner. | "Advice is not enough, so Tenure also adds a gate to the Jira workflow. Moving this migration to Done while it is with the Probation agent fails, with the reason. Unassigning it, handing it to another agent, or removing the label does not open the gate either. A person has to take the work over." |
| 6 | 2:05–2:25 | **Earned trust.** `TNR-D` (docs): assign to **Tenure Test Agent**. Tenure's comment: "Finishing this work item: allowed. Trusted on docs work." and "Tenure Test Agent finished it and moved it to Done (simulated run)." The status shows Done. | Assignee → Tenure Test Agent. ✂ Cut the 5–10 s until the comment appears. | "Trust is per kind of work. The same agent is Trusted on docs, so Tenure lets it finish this docs item. The test agent's run is simulated, but what happens next is real." |
| 7 | 2:25–3:00 | **The reopen and the review.** Add the comment "Reopening: the Docker section still says Node 18." and move `TNR-D` to In Progress. Tenure comments "Tenure is reviewing this reopen of Tenure Test Agent's work." Then the panel's **Outcome review** timeline, zoomed on the last card: **Approve record_outcome_signal?** with its evidence, quoting the reopening comment. | Comment → Save. Status → In Progress. ✂ Cut the about 20 s review wait. Refresh the panel. Zoom on the Approve card, not the raw arguments above it. | "Later, a person reopens it: the Docker section still says Node 18. Tenure's Outcome Reviewer, an AI agent, reads the work item, its history, the comments and the agent's record. It decides this was the agent's doing and proposes recording a reopen, quoting the comment as evidence. It cannot write anything itself." |
| 8 | 3:00–3:25 | **Differentiator (held shot).** Click **Approve**. The timeline shows "Approved by" you and the read-back "1 reopened of 7 docs outcomes. Supervised." The record card's docs level changes from **Trusted** to **Supervised**. | Approve. ✂ Cut the about 5 s until the read-back. Hold 4 s on the read-back and the Supervised level. | "A lead approves, and only then does the record change. The read-back confirms it: one reopen in seven docs outcomes, so the agent drops from Trusted to Supervised. The AI found the evidence. The rules set the level. A person approved it." |
| 9 | 3:25–4:00 | **How it's built on Forge.** The architecture diagram, then `manifest.yml` scrolled past the module list. Caption: **Built on Forge: runs on Atlassian**. | None. | "Tenure runs entirely on Forge. A Jira workflow validator is the gate. A Jira issue panel and a global page show the record. Jira event triggers and queue consumers record outcomes and run the agents on Forge LLMs. A Rovo agent and Rovo actions serve Rovo Chat, and the same tools are exposed through rovo:mcp for outside agents. A scheduled trigger and a web trigger handle retries and Bitbucket pull requests. There are no outside servers." |
| 10 | 4:00–4:15 | **Proof.** Text card: "Live eval, 10 scenarios: 9/10 (10 Dec 2026, $0.84)", "96 automated tests", "Every AI write waits for a person". | None. | "The reviewer is tested against ten scripted cases with the real model: nine of ten passed in the latest run. Every write it makes waits for a person." |
| 11 | 4:15–4:30 | **Close.** Text card: the sharing link from the Devpost entry, the GitHub repo and `skill/skill.md`. The line **Rules decide. AI proposes. People approve.** | None. Hold 5 s. | "Tenure: earned autonomy for AI teammates. Install it from the link below, and give your agents the skill file so they ask before they act." |

**Total: 4:30.**

## The differentiator, frame by frame

- **Shot 8, the read-back.** After Approve, the timeline shows "Approved by" and "1 reopened of 7 docs outcomes. Supervised.", and the record card's docs level changes from Trusted to Supervised. Hold 4 seconds.
- **Shot 5, the gate.** The red "Transition failed" banner in Jira's own status menu. Hold 3 seconds.
- **Shot 4, the MCP answer.** "denied" with the assignee note in the Claude Code terminal. Hold 3 seconds.

## Text for the Devpost entry (Forge and bonus requirements)

- **Forge:** Tenure is a Forge app on Jira, eligible for Runs on Atlassian. It uses `jira:workflowValidator`, `jira:issuePanel`, `jira:globalPage`, `rovo:agent`, `action`, `rovo:mcp`, `llm` (Forge LLMs), `trigger`, `consumer` (Forge queues), `scheduledTrigger` and `webtrigger`.
- **Best app with Atlassian MCP:** Tenure's `check_autonomy`, `get_mission_brief`, `report_run`, `get_work_item_history` and `get_work_item_comments` are exposed through `rovo:mcp`. Shot 4 shows Claude Code calling `check_autonomy` live. `report_run` with `agentName` lets an outside agent earn or lose trust when a person closes or reopens its work.

## Read-aloud check

About 530 words of voice-over at 150 words a minute take about 3:30. Each slot fits its words at 150 wpm, with room for clicks: shot 1 (23 words, about 9 s in 10 s), shot 2 (56 words, about 22 s in 25 s), shot 3 (59, 24 s in 30 s), shot 4 (75, 30 s in 35 s), shot 5 (55, 22 s in 25 s), shot 7 (52, 21 s in 35 s with a ✂ cut), shot 8 (43, 17 s plus a 4 s hold in 25 s), shot 9 (77, 31 s in 35 s), shot 10 (28, 11 s in 15 s), shot 11 (25, 10 s plus a 5 s hold in 15 s). Held shots: 3 + 3 + 4 + 5 = 15 seconds. If a take runs long, shorten shot 9 first; it reads well with only the first three sentences.

## Gaps (true today, 10 Dec 2026)

- **Timeline JSON:** the review timeline shows raw JSON arguments and the agent's account ID above the Approve card. The hub sync fixes this. Until then, zoom on the Approve card (shot 7).
- **Production not checked yet:** production tool names and pages haven't been seen on a production install. Check both once after installing from the sharing link.
- **Waits:** the brief and the review each take about 20 seconds (cut in the edit), and a page can take about 20 seconds to render after a deploy (README, #43). Don't deploy on recording day.
- **Model wording varies:** the brief and the review are written by a model. In the 10 Dec live eval the reviewer once skipped `record_verdict` (#76). The rehearsal on 9 Dec matched every frame above.
- **Simulated test agent:** the test agent's finish (shot 6) is simulated by Tenure. The voice-over says so.
- **Teamwork Graph:** not used, so it's not claimed.
