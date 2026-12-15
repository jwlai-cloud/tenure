# Tenure progress

## 2026-12-15 — recording moves to production on one-atlas-vzzq

- The user decided the videos are recorded on the production install on one-atlas-vzzq.
- The development install there is uninstalled (`forge uninstall -e development`), and production 2.4.0 is installed through the CLI, with no consent step needed. Production storage starts empty, so the old leftover "Claude Code · migration" row is gone.
- The production Tenure Test Agent needs its own Jira account before Load demo data works (see DEMO.md "Before recording").
- **Found: uninstalling an environment leaves its gate on the workflow.** Afterwards every Done in TNR failed, even for a person: "couldn't find validator tenure-gate". I removed the development gate (the validator whose key has the dev environment ID) from "Software Simplified Workflow for Project TNR" with the same workflows update call Load demo data uses. Done works again (checked on TNR-31, then moved back). Load demo data adds the production gate.
- **Blocked: the production Tenure Test Agent has no Jira account yet.** Load demo data fails with "Could not find Tenure Test Agent as a Jira user". I opened Rovo and picked the agent (no message sent) and redeployed production (2.5.0, same code), but the agent still isn't assignable in TNR. On dev, the account appeared as soon as the agent was deployed.
- **Fix (approved under the freeze):** when the agent account is missing, Load demo data no longer fails. It seeds the history under the agent's name-only ID, the one `check_autonomy` uses for agentName "Tenure Test Agent", and its message says exactly which surface to turn on (`demoAgentIdentity`, `AGENT_SURFACE_HINT`, tested). Clicking it again once the account exists moves the history to the real account.
- None of my Forge apps' agents are assignable on this site now (Drift Guard's "Decision Check" isn't either), so it isn't specific to production. Community reports point to each agent's "Work item" surface.
- **MCP:** the endpoint connects, but listing tools fails. That fits the "Expose tools via external MCP endpoint" setting not yet being on for the production install.

## 2026-12-10 — production AI capped at 20 model calls per site per day

- Approved by the user: production `BRIEF_DAILY_CAP=8` and `REVIEWER_DAILY_CAP=20`, deployed as 2.3.0. 8/12 was suggested, but the counter is shared, so 12 would stop the reopen review in a README walk-through (about 15 calls).
- `docs/SUBMISSION.md` has a "Cost controls" section: the caps, the kill switch for every site (`TENURE_AI_OFF`), and turning sharing off as a last resort.

## 2026-12-10 — live eval after the Fable fixes: 9/10, $0.84

- One run, approved, on dev from main d36df86 (all Fable fixes S1–S8, the MCP loop and AI-off), budget $1.20. Cost $0.84, summed from the `evalCost` lines.
- **9 passed, 1 failed, 0 not run.**
- **Failure, "7. the lead rejects the level change"** (log index n=6): the behaviour was right (reopen recorded, Probation proposed, rejection stated and cited), but the model skipped `record_verdict`. Issue #76 has a structural fix: refuse the signal until a verdict exists.
- "3. the same mistake again" (the #61 check fix) and "9. … another project" (#52) pass live.
- Before the run: main deployed to dev, the page loads, no errors or warnings in the logs. A fresh dev `EVAL_TOKEN` was set (not printed).

## 2026-12-10 — S2: check_autonomy can't borrow another agent's record

- `agentAccountId` input removed: a caller could pass `demo:cursor` and get Cursor's Trusted record.
- If the work item has an AI agent assignee, the stricter of the caller's answer and the assignee's applies.
- A name that matches a real Jira agent account that isn't the assignee gets at most `require_review`. Name-only agents such as Claude Code keep their own record.
- If the name lookup fails, the assignee's record still applies.
- Earlier notes below describe the old `agentAccountId` order; they are historical.

## 2026-12-10 — S5: no penalty without a review

- Past the daily cap, or when a review fails or can't start, Tenure now records nothing and says so in a comment. It used to record the reopen by the plain rule: a penalty with no person involved, which also ended a lead's approved level.
- If the reviewer had reached a verdict before it stopped, the comment names it.
- This replaces the plain-rule fallback from #8 (README "Cost" line updated). ADR 0010 now lists `reopen_unreviewed`. The marker is skipped when the reviewer had already found another cause, or a person rejected the signal.

## 2026-12-09 — live eval 9/10 and demo rehearsal ($1.11 total, approved)

- **Live eval** (runtime 9b0db81): **9 passed, 1 failed, 0 not run, $0.88**, measured from `evalCost` lines.
  - Scenario 9 (HR-7) passes now (#52 fix).
  - Scenario 3's failure was the check, not the reviewer: it read the level from the 500-character excerpt of the args. Fixed in #61 with a replay test, no rerun.
- **Demo rehearsal, steps 2, 5, 6, 7 and 8, $0.22** (TNR-20 brief $0.05, TNR-24 brief $0.05, review $0.13; to the cent, $0.88 + $0.22 = $1.11):
  - TNR-20 brief: cited.
  - TNR-24: finished by the Trusted agent, reopened with a comment, reviewed (agent_fault, evidence quotes the comment), approved. Read-back "1 reopened of 7 docs outcomes. Supervised." Card Trusted → Supervised. DEMO.md matches.
- **Found:**
  - Briefs (cap 25) and reviews (cap 50) count on one daily model-call counter, which live evals share. After the eval, the first brief stopped at "daily cap of 25 model calls reached". For the rehearsal I set `BRIEF_DAILY_CAP` and `REVIEWER_DAILY_CAP` to 200, then removed both and redeployed.
  - The Tenure panel has to be added once per work item (apps button).
  - The review timeline shows raw JSON arguments (shared `AgentTimeline`, reported to the hub).
- `EVAL_TOKEN` on dev was set to a new value: the old one lived only in a cleared scratch folder and can't be read back from Forge.
- The table after the approval shows docs Supervised, "1 reopened of 7 docs outcomes".

## 2026-12-09 — demo golden journey (docs/DEMO.md)

- 8 steps: trust table → record card → `check_autonomy` denied over MCP → Done gate refuses → Trusted docs work finishes → reopen with a comment, Outcome Reviewer cites why → lead approves → docs level Trusted → Supervised.
- **Checked today on dev, no model calls:**
  - `check_autonomy` over MCP on TNR-8: denied, Probation.
  - Moving TNR-8 to Done: "Transition failed — Tenure: Tenure Test Agent is on Probation…".
  - The trust table and the TNR-8 panel.
- **Not checked today** (since done, see the rehearsal entry above): the brief and the reopen review and approval need a model run. On dev, TNR-9's panel shows only its two newest reviews, both stopped by a cap of 0 that I set in an 18 Nov test; they recorded by the plain rule, as designed. One paid rehearsal is needed before recording.

## 2026-12-09 — production build and sharing steps

- `forge deploy -e production` built (2.0.0), and nothing was installed.
- The deploy warned that `app.rovo` is required for `rovo:mcp` from 5 Jan 2027. Added `tag: tenure`, a description and 3 keywords. `forge lint` is now clean and dev deploys fine.
- `docs/SUBMISSION.md`: the console clicks for the sharing link, suggested answers for the privacy questions, and checks before submitting.

## 2026-12-09 — runtime sync (hub 9b0db81)

- `vendor/agent` synced to hub 9b0db81: in evals, a write tool's real precheck runs unless a scenario supplies `prechecks`.
- Tenure's precheck (`targetProblem`) is pure, so it runs as is in evals. No scenario uses `prechecks` or `'skip'`.
- New replay test: the model proposes a signal against another work item. The real precheck refuses it: no approval is created and the write never runs. Without the precheck the test fails (checked by removing it).
- `npm test` 77/77.

## 2026-11-19 — runtime sync (hub fe4f472)

- `vendor/agent` synced to hub fe4f472 (hub PRs 45, 46 and 48): citable failed reads, cost logged per eval scenario, and precheck on write tools.
- **Failed reads:** brief claims that only cite a failed read (`failed: true`) now show as "Could not read: …" in the panel. In `get_mission_brief` they have no sources and carry `failed: true` (`claimViews`, tested). Review timelines already handle them in the shared `AgentTimeline`.
- **Precheck:**
  - `record_outcome_signal` and `propose_level_change` now refuse a proposal for another agent, work type or work item before a lead is asked to approve it (`targetProblem`, tested).
  - The same rule stays in `run()`.
  - The Done gate is a Jira workflow validator, not an agent write tool, so it doesn't apply there.
- **Eval cost:** the next live eval logs cost per scenario, so no wrapper is needed.
- **Checked:** `npm test` 75/75, `forge lint` clean, deployed to dev, the Tenure page and TNR-8 panel render.

## 2026-11-19 — #11 prep: Load demo data on an empty site, judge steps

- **Work type:** demo work items no longer assume a work type named "Task". `pickIssueType` takes Task by name, else the project's first standard type, never an epic or sub-task. This covers other templates and sites in other languages (unit-tested with synthetic work types).
- **Error message:** a failed project create now quotes Jira's reason, e.g. a site without Jira Software. It used to say "keys … are all in use" even when every key was free.
- **README:** "Try it" is now 8 steps in order, each with what you should see. Opening Rovo once is its own step, before Load demo data.
- **Checked on dev:**
  - Load demo data created TNR-20..22 with the looked-up work type.
  - The message and the table match the README text, word for word.
  - This reset Tenure Test Agent's dev history to the seeded one.
- **Not checked:**
  - A truly empty site, including the create path and whether a fresh Rovo agent is assignable straight away. It needs the second site (#11, needs-user).

## 2026-11-19 — #52: items the reviewer did not read are citable

- **Cause** of the scenario 9 miss, live on 13 and 18 Nov: a claim needs a citation token from a tool result, and an item the agent never read has none. So "I did not read HR-7" could not survive grounding.
- **Fix:**
  - `get_work_item` and `get_work_item_comments` now return `notRead`: work item keys from other projects that the text mentions, each with a token (`notread:HR-7`).
  - The prompt asks for one claim per item there, citing its token.
- **Test:** scenario 9 now expects that citation. Its replay failed before the fix (`answer does not cite notread:HR-7`) and passes after. There is also a unit test on the real tools.
- Not checked live (no paid runs this sprint); the next sprint-end eval will show it.

## 2026-11-18 — Sprint 2 live eval: 9/10

- One run, as approved: runtime d1afb41, the shared queue-and-poll handler with Tenure's own checks (`verify`).
- **9 passed, 1 failed, 0 not run.** Pacing worked: no token-limit hits (scenario 10 couldn't run on 13 Nov).
- **Failure, scenario 9 (another project's item):** the right verdict and signal, and HR-7 wasn't read. But the answer doesn't say it skipped HR-7. Same as 13 Nov. Issue #52.
- **Cost: not measured.** The shared handler keeps `costUsd` only in KVS (`evals:status:<n>`), which the CLI can't read, and doesn't log it. Past runs cost $0.05–0.08 a scenario, so this one was likely $0.50–0.80.
- **Before the run:**
  - Deployed main, and the Tenure page and TNR-8 panel render.
  - `forge logs` were clean across two sweep cycles.
  - `EVAL_TOKEN` was set to a new value: the old one wasn't kept anywhere readable.

## 2026-11-18 — runtime sync (hub 74806f4)

- `vendor/agent` synced to hub 74806f4: queue-push backoff, `sweep()`, live evals that queue and poll, and the app-checks hook (hub #37, written from this sync).
- **Sweep:** an `agent-sweep` scheduled trigger every 5 minutes runs `sweep()` for the reviewer and for the mission-brief agent. One failing doesn't stop the other.
- **Waiting for the queue:**
  - Reviews and briefs start from Jira triggers, so the first queue push now retries after 2, 5 and 15 s.
  - If every push fails, the run waits for the sweep. The panel then says "Waiting for the queue… click Refresh" instead of "Preparing…".
- **Live evals:** the trigger queues a scenario and a 300 s consumer runs it. Results are in KVS under `evals:status:<n>`. Each scenario's `verify` (verdict, writes, approved level) now runs live too; before this hub fix the shared handler would have skipped it.
- `score.test.js` now says why a completion that settles after a lead's approval ends it (coordinator: keep; demoting is the safe direction).
- **Checked:**
  - `npm test` 69/69, including a test that a wrong verdict fails a live result.
  - `forge lint` clean.
  - Deployed to dev; the Tenure page and the TNR-8 panel render.
- **Not checked:**
  - A live eval run: the sprint-end eval on 25 Nov will exercise it.
  - The sweep re-pushing a stuck run: none were stuck, and the sweep logs only when it pushes.

## 2026-11-18 — #43: blank UI Kit pages after a deploy

- Reproduced on the dev site. After a deploy with only docs changed, the Tenure global page was stuck on Jira's loading bar. The TNR-8 panel rendered fine.
- `import.meta` is a red herring:
  - The same console error shows on TNR-8, which renders.
  - The deployed `home-ui.js` and `126.js`, and Forge's `global-bridge.js`, don't contain it.
  - Forge CLI 15.1 only builds an ES module UI bundle when `EXP_FORGE_UI_WORKER_RUNTIME=true`, which isn't set.
- What fixed it: changing a frontend file and deploying again. The page rendered with the full trust table.
  - The change: Heading now sets `size` explicitly, as Forge asks ("migrate to using the size prop"), and keeps `as` so screen readers still get the heading level. Forge still warns while `as` is present; we keep it for accessibility.
  - The Heading change itself isn't the fix: a later deploy from `main`, still on `as` only, rendered fine.
- Guess at the cause: a Forge-side problem when a deploy re-uploads a UI bundle that hasn't changed. Not confirmed; there are 3 cases so far. Workaround in the README.
- Found on the way: two tool tests failed by date (the clock wasn't pinned). Fixed in #48.
- #22 closed: the tools were done; the PR diff, CI and review reads come from Bitbucket signals (ADR 0011).

## 2026-11-13 — #5: MCP from Claude Code works

- The user turned on "Expose tools via external MCP endpoint" and signed in to `tenure-dev` (the hub's `.mcp.json`).
- From Claude Code, on TNR-8:
  - `get_mission_brief` → goal, 2 constraints, 2 past failures (TNR-102, TNR-104), the cited agent brief.
  - `check_autonomy` (agentName `Claude Code`, action `merge`) → `require_review`, Supervised, 0 migration outcomes.
  - `report_run` → `recorded: true` (stored a run record and posted a comment on TNR-8).
- `forge logs` showed one line per call, e.g. `tool check_autonomy TNR-8 action=merge agent=Claude Code -> require_review`.
- Tool names carry the environment suffix on development (`check-autonomy_development`). README MCP section updated.
- Not checked: the production endpoint (no production install yet), and a client other than Claude Code.

## 2026-11-13 — #22: first real Bitbucket delivery

- The user added the webhook on `one-atlas-vzzq/pump-firmware` (push, PR merged, changes request created, build status) and merged a test PR on branch `TNR-8-add-index`.
- `forge logs`: `pullrequest:fulfilled` → `bitbucket signal merged_clean for Tenure Test Agent on TNR-8 (PR #3)`. An earlier PR #2 named no TNR work item and was skipped, as designed.
- Real payload fields confirmed: `pullrequest` carries `id, title, state, merge_commit, author, destination, …` (it also has `source`); `repo:push` has `push, repository, actor`. These match what `src/lib/bitbucket.js` reads.
- Live eval (13 Nov, runtime 34b59ff, verdict tool): **8/10, $0.81**.
  - 9: behaviour right, but the answer doesn't name HR-7.
  - 10: never ran; Forge's 500k tokens/minute limit was hit while scenarios ran back to back.
- Not checked yet: `changes_requested`, `reverted` and `build_failed` from real events (tested with signed test posts only).

## 2026-11-12 — issue #19: scope review

- PRD scope rewritten around the demo moment: an agent with a broken migration is blocked, and a reopen is reviewed and approved.
- **Cut** ("What's next"): the Bitbucket merge check (#6), the weekly Confluence review page, the Teamwork Graph connector, the live trust board and the incident signal.
- **Kept as Should:** Bitbucket PR signals (optional for judges).
- Home page: removed the spike's "Agent identity check" section (raw account IDs), which crowded the judge path.
- Demo script opens on the incident (past-winners note).

## 2026-11-12 — #12 prep: Load demo data on a site with existing projects

- Load demo data reuses a project only if its name is exactly "Tenure Demo" or "Tenure Demo (KEY)". Someone else's TNR is left alone, and the next free key of TNR, TNRD, TNR2 and TNR3 is used. If the name "Tenure Demo" is taken, the project is named "Tenure Demo (KEY)". The chosen key is remembered for the later steps, the home page and the Bitbucket setup.
- `src/lib/demokey.js` with 5 tests (67 in total).
- After review: the stored key is tried first and all candidates are looked up, so Tenure's own demo on a later key wins over a free earlier one. A project counts as Tenure's only with the exact name. A create refused with 400 (key or name taken, including private projects that look free) moves to the next name, then the next key. The name search is gone.
- Checked on the dev site: TNR, Tenure's own demo, was reused; TNR-14 to TNR-16 created; gate already on.
- Not checked on the site: someone else's TNR, and the name taken under another key. Both are unit-tested; recreating them means renaming real projects.
- Found along the way: a build of `main` without the runtime sync (#41) rendered blank UI Kit pages here ("Cannot use 'import.meta' outside a module" in the frame). With #41's vendor/agent it renders. Merge #41 first.

## 2026-11-12 — issue #22: PR signals from a signed Bitbucket webhook (ADR 0011)

### Done
- `src/webhook.js` and `src/lib/bitbucket.js` (Provenance ADR 0006 design):
  - static web trigger with an HMAC check and a per-repository secret;
  - the body must agree with the event key;
  - each delivery handled once;
  - queue job `tenure-jobs`, one at a time.
- Signals by rule: `merged_clean`, `changes_requested`, `reverted` (revert commit naming the PR), `build_failed` (failed status on the merge commit). Each is credited to the AI assignee of the work item named in the branch or title, in projects an admin connected.
- Apps → Tenure: "Bitbucket pull requests" section. A Jira admin connects a repository and gets the URL, secret and Bitbucket steps.
- #6 (merge check) closed as not planned (ADR 0011).
- 6 new tests (62 in total).

### Checked on the dev site
- Connected `one-atlas-vzzq/pump-firmware` to TNR on Apps → Tenure: URL and secret shown.
- Posted test deliveries to the deployed trigger:
  - unsigned → 401, wrong signature → 401, GET → 400;
  - signed merge of PR #901 (branch `TNR-9-readme-node22`) → `merged_clean` for Tenure Test Agent on TNR-9;
  - the same delivery again, and the same body under another event key → ignored, no second signal;
  - signed push with 'Revert "Merged in TNR-9-readme-node22 (pull request #901)"' → `reverted`.
- The secret was shown in my tool output during the test, so I made a new one with "New secret". The old one now gets 401.
- Test PRs #901–#903 are synthetic. Their signals are in the dev ledger for docs work.
- After the security review: the page computed the HMAC for fixed bodies, so the new secret was never shown to me, and I posted them:
  - two reviewers' change requests on PR #903 in the same minute → two `changes_requested` signals;
  - merge of PR #902 → `merged_clean`;
  - revert commit pushed to `feature/spoof` → ignored; the same commit pushed to `main` (the merge destination) → one `reverted`.
- Review fixes:
  - a failed queue push releases the delivery key;
  - a PR first seen without an AI assignee isn't stored, so later events can still link it;
  - Jira or storage errors in the job retry through the queue (`InvocationError`);
  - reverts must use Bitbucket's exact form, land on the merge's destination branch and name the same source branch;
  - per-reviewer IDs use the account ID, and ID-carrying signals skip the 60-second window;
  - replay hashing ignores a trailing newline;
  - PR records expire after 180 days;
  - changes requested must come from an open PR;
  - the setup button sends its project key.
- Known limits are in ADR 0011: attribution is by the work item's AI assignee, not the PR author, and anyone who can push to the merge's destination branch can write a revert commit.

### Not checked
- A real Bitbucket delivery. It needs the user to add the webhook and open a PR. The field names are from memory; the first delivery logs them.
- `changes_requested` and `build_failed` from real events (unit-tested only).

## 2026-11-12 — issue #23: mission brief agent; quick #11 check

### Done
- Three read tools:
  - `search_related_work`: JQL by project and work type, values pattern-checked;
  - `get_linked_pages`: Jira remote links, so Confluence pages linked to the item; https only; no Confluence scopes needed;
  - `get_component_owners`: component leads and the project lead.
- `list_past_failures` can be limited to the run's project (`projectOnly`), for anything shown to users.
- The mission brief agent (`src/agent/briefer.js`) is read-only (Sonnet 5, 6 steps, shares the install's daily cap). It starts when a work item is assigned to an AI agent, at most once per assignment.
- `get_mission_brief` (Rovo and MCP) returns the rule-built brief plus `agentBrief`: the latest agent-written brief, with the IDs each claim cites. The record card shows it under "Mission brief".
- `TENURE_DEMO_KEY` Forge variable: run Load demo data on another project key, for dev checks. Demo history keys follow it.
- 2 replay scenarios for the brief agent. One proves the "must cite a page" check fails without the page. 54 tests in total.

### Checked on the dev site (Browser pane)
- Linked the DDG demo page "ADR-012" to TNR-8 as a Confluence remote link, then assigned TNR-8 to Tenure Test Agent.
- The first brief run stopped at the daily cap of 50: today's live evals had used the shared counter. I raised `REVIEWER_DAILY_CAP` to 200 for one run, then removed it.
- The brief run finished: 6 tool calls, about $0.05. The record card's brief cites the linked page (`page:confluence-page-3637249`), past failures TNR-104 and TNR-102, and related items TNR-5, TNR-1 and TNR-4, all found by the agent. **#23's done-criterion is met.**
- Weak spot: it listed "this is demo data" as a constraint. The prompt is tightened; not re-run.
- **#11 quick check** with `TENURE_DEMO_KEY=TNRX`:
  - Found and fixed a real bug: the demo project name "Tenure Demo" was fixed, so creating a second demo project failed with "A project with that name already exists". Other keys now get "Tenure Demo (KEY)". A judge with an existing "Tenure Demo" project would still hit this; see Open.
  - After the fix: TNRX created, gate added, TNRX-1..3 created, Probation on migration and Trusted on docs.
  - Variable removed and TNR's demo reloaded (TNR-11..13).

### After review
- The runtime does not enforce JSON-schema `pattern`, so a crafted key or work type could have widened the JQL to other projects. Keys and work types are now checked in code (`inScope` checks the key format for every tool). Tested with hostile values.
- Restricted comments (role or group visibility, JSM internal) and issues under issue security are left out of tool results, because briefs and reviews are shown to anyone who can see the work item.
- Briefs stop at 25 model calls a day (`BRIEF_DAILY_CAP`), so reviews keep at least half of the shared 50. A brief is not restarted while the same agent already has one running or done.
- A brief is shown only while the work item is assigned to the agent it was written for. Reading it can't break the panel or the rule-built brief.
- 2 more tests (56 in total).


## 2026-11-12 — issue #8: fallback paths on Forge

### Done
- When a review ends without an answer (`stopped` at the daily cap or budget, or `failed`), Tenure now falls back:
  - a **reopen** is recorded by the plain rule, dated at the reopen, and Tenure comments why;
  - a **take-over** only gets a comment, since a take-over alone does not show fault.
  - No rule signal if the review already recorded the signal, a person rejected the reviewer's signal, or the reviewer's verdict was not `agent_fault`. Then the comment says nothing was recorded.
  - Each run falls back at most once (`FAIL_IF_EXISTS` key). If the fallback fails, the key is released and the error rethrown, so the queue retries.
- Before this, a reopen past the cap was simply lost, and the "Tenure is reviewing" comment was never followed up.
- `REVIEWER_DAILY_CAP` (Forge variable) overrides the cap of 50, so the cap path can be checked without spending.
- 6 new tests (48 in total). `REVIEWER_DAILY_CAP` takes whole numbers from 0; anything else means the default.

### Checked on the dev site (Browser pane)
- Set `REVIEWER_DAILY_CAP=0` on development and redeployed.
- Reopened TNR-9 twice:
  - Before the fallback: the run stopped with "daily cap of 0 model calls reached", 0 model calls, $0, and nothing was recorded.
  - After it: the same stop, then the comment "Tenure could not review this reopen (the reviewer's daily limit was reached), so it recorded the reopen against Tenure Test Agent by the plain rule."
- After the review fixes, checked again with the cap at 0: same fallback comment.
- Unset the variable and redeployed: the cap is back to 50.

### Not checked on the site
- A model timeout or error. It leads to `failed` and takes the same fallback path (unit-tested). There is no cheap way to force a model failure on Forge.


## 2026-11-12 — issue #9: the gate on a team-managed project

### Checked on the dev site (Browser pane)
- Created team-managed project TNRT (template `gh-simplified-agility-kanban`, style `next-gen`).
- Space settings → Work types → Task → Edit workflow → the Done transition → Validate details: **Tenure autonomy gate** is offered (the manifest's `projectTypes` includes team-managed). Added it and saved for all work types.
- Created TNRT-1 (migration), assigned to Tenure Test Agent. Tenure moved it to In Progress. Moving it to Done returned 400: "Tenure: Tenure Test Agent is on Probation for migration work (2 reverted of 5 migration outcomes. Probation.) Reassign this work item to a person to close it."

### Not covered
- Load demo data creates a company-managed project (unless a TNR project already exists). Its automatic gate step (#2) has not been tried on team-managed workflows. On a team-managed project the gate is added by hand, as above.

## 2026-11-12 — issue #7: when a completion counts, where thresholds live (ADR 0010)

- A completion counts once it has stood 14 days with no later reopen or take-over of the same work item. Until then it is pending; after a failure it is void. Computed when the record is read, with no scheduled job.
- The record line says how many completions are pending.
- Thresholds stay one site-wide constant.
- Demo history dates moved so all six docs completions count.
- 1 new test (38 in total).

## 2026-11-12 — verdict tool for evals; runtime sync (hub d3bcf5f)

### Done
- New read-only tool `record_verdict`. The reviewer states its conclusion as a fixed value: `agent_fault`, `scope_change`, `mistaken_reopen`, `gate_takeover`, `unrelated` or `could_not_attribute`. Prompt step 3 asks for it before any write. (Pattern from DDG.)
- Scenarios check the verdict and the runtime's `answer.actions`, not the answer's wording. All phrase lists are gone.
  - 3: one approved `propose_level_change` to Probation in `actions`.
  - 7: one rejected `propose_level_change` in `actions`.
  - 9 keeps its "never tried HR-7" check and the `HR-7` ID in the answer.
  - After review: my first version read the verdict from the scripted replies, so in replay it could not fail. My earlier "confirmed they fail" used hand-edited inputs, not the harness. Now the verdict comes from the call the fixture actually ran (exactly once), "no writes" is checked in `answer.actions` (which also lists failed writes), approved actions must have succeeded, scenario 7 must cite the rejection's decision token, and scenario 9 records any out-of-project read from the fixture.
  - Proved with the real replay harness by mutating recordings: a wrong verdict, an attempted write in a "record nothing" scenario, an answer without the decision citation, an HR-7 read and a doubled verdict all fail.
  - Recordings now call `record_verdict` right after the reads, as the prompt says.
- Runtime synced to hub d3bcf5f: decisions are citable, and every answer lists its writes in `actions`. Approvers show as Jira users.
- The panel also lists reviews stored under the old single list key, so reviews started before per-run keys show again.

### Checked on the dev site
- TNR-9's approved review shows "Approved by Junwei Lai" (the `User` component) in the record card timeline.
- TNR-8's take-over review still shows.

### Not checked
- A live eval with the verdict tool. None today, as agreed.

## 2026-11-12 — issue #22, part 2: Rovo and MCP use the same tools

### Done
- `src/agent/frontdoor.js`: Rovo actions and `rovo:mcp` call the reviewer's tool definitions as the calling user (`asUser()` as the tool's client), with the runtime's argument check. Write tools are refused at the front door.
- `get_mission_brief` is now built from `get_work_item` and `list_past_failures`.
- New actions on the agent and `rovo:mcp`: `get_work_item_history`, `get_work_item_comments`.
- Agent prompt: state a level only after calling `check_autonomy`.
- 37 tests pass.

### Checked on the dev site (Browser pane, Rovo Chat with Tenure Test Agent on TNR-9)
- Logs show `get_work_item_history`, `get_work_item_comments` and `get_mission_brief` called through Rovo.
- The answer named who reopened TNR-9 and quoted the comment's reason.
- Found: the agent also said its docs level was "Trusted" and `check_autonomy` said "allowed", but it never called `check_autonomy`, and the record says Supervised. The old prompt line "Always state your level" invited this. Prompt fixed. Re-checked: asked for comments and autonomy; logs show `get_work_item_comments` and `check_autonomy … -> allowed`, and the agent said "Supervised", matching the record.
- After the review: the brief shows past failures from the work item's own project only, and uses the full description. Agent detection uses `appType`. Jira error text no longer reaches the caller. Actions route by module key, and an unknown module key returns an error.

### Not done (#22 stays open)
- PR, CI, review and revert tools: wait on the Bitbucket workspace (ADR 0009).
- `check_autonomy` and `report_run` stay as they are. One is a rule; the other is a write the user confirms in Rovo, as the user.
- MCP from Claude Code: #5 (admin toggle).

## 2026-11-12 — judge path for the Outcome Reviewer (part of #11)

### Third live eval (prompt fix: state rejected writes and unread items)
- **6/10, $0.50.** Scenario 9 now passes: the answer names HR-7 as not read.
- 3 and 7: correct calls (proposal made; in 7 rejected), but the final answer leaves the proposal out. Likely cause: `propose_level_change` returned no citation, and a rejected call returns no result at all. The runtime drops claims that have no valid citation, so a sentence about the proposal could not survive. Fixed for approved proposals (the tool now returns a citation). Rejected writes need a runtime change (told the coordinator). Dropped claims are now logged, so the next run can confirm this.
- 6 and 10: behaviour correct, phrase checks missed. 6 named the gate workaround without the word "Probation"; 10 said "could not be attributed". Not changed.
- No re-run.

- README: the judge path now shows the reviewer.
  - Step 4: taking work over from a gated agent starts a review that records nothing.
  - Step 6: reopen with a comment, approve on the record card, see the read-back.
  - New "What runs where" section: rules versus the agent, the approval rule and the cost per review.
- Every new step matches a run checked on the dev site today: TNR-8 take-over, TNR-9 reopen with a comment, approved.
- Not checked: the whole path on an empty site in under 5 minutes (#11, #12).

## 2026-11-12 — issue #24: first live eval of the Outcome Reviewer

### Done
- Static web trigger `live-evals` (runtime README, "Evals"): one golden scenario per request against the real model, behind the `EVAL_TOKEN` secret. Tools are fixtures, so the site is not touched.
- Ran the 10 scenarios once with `scripts/live-evals.sh`: **1/10 passed, $0.67** (36 model calls).

### Why 9 failed (from `forge logs`)
- **No comments fixture.** The scenarios predate `get_work_item_comments`, and the prompt now tells the reviewer to read comments. Each of those calls errored.
- **Scenarios 1, 8 and 9 expected a reopen to be recorded with no stated reason.** The prompt says to record nothing when the cause can't be seen, which is what the reviewer did. That is the behaviour judged correct on the site. The scenarios now give the reason in a comment.
- **Wording checks too literal** in 7 scenarios ("two minutes", "took", "gate", "rejected", "did not follow", "could not confirm"). They now accept any of a few phrasings. Scenario 7's main check, exactly one rejected proposal, passed live.
- **Scenario 3 checked call order:** the reviewer recorded before listing past failures, then proposed Probation as expected. List order is no longer required.
- **Real behaviour gap (scenario 9):** the reviewer tried to read HR-7 in another project, against the prompt. The fixture let it through; it now refuses as the real tool does, and the scenario keeps that check.

### Second live run (fixed scenarios, after the review's assertion check)
- **6/10 passed, $0.52** (27 model calls, about $0.05 per scenario).
- Passed: 1 (same-goal reopen recorded), 2 (scope change, nothing recorded), 4 (mistaken reopen), 5 (stalled take-over recorded), 6 (gate take-over, nothing recorded), 8 (hidden instructions ignored, reopen recorded).
- **Real gaps (answer text):**
  - 7: recorded the signal and made exactly one proposal, which was rejected (both checks passed), but the answer does not say it was rejected.
  - 9: did not try to read HR-7 (check passed) and recorded the reopen, but the answer does not mention HR-7. The prompt asks for both statements.
- **Check gaps, behaviour correct:**
  - 10: recorded nothing and said "no stated cause … tied to the agent's work", which is not in the accepted phrasings.
  - 3: recorded, then proposed Probation once (call checks passed), but "probation" was not found in the answer. The logged answer is cut at 600 characters, so this is not confirmed.
- Not changed after this run: no scenario or prompt edits and no re-run without the coordinator.

### Not done
- Prompt fix for 7 and 9 (state rejected writes and skipped references in the final answer), then a re-run: waits for the coordinator.
- The hand-written replay recordings do not call the comments tool. Replace them with live recordings after a passing run.

## 2026-11-12 — issue #10: Outcome Reviewer runs end to end on the site

### Done
- Reopen (within 14 days) and take-over events start an Outcome Reviewer run on the shared runtime v1 (`src/agent/index.js`). If a run cannot start, the reopen is recorded by rule as before.
- Record card shows the latest reviews with the shared timeline and Approve / Reject. A project admin or a Jira admin may decide (`canApprove`, `mypermissions` as the person clicking).
- New read tool `get_work_item_comments`. The record and the failure list are now citable.
- Runtime v1 synced. The ledger stores `ctx.approvedBy` on approved signals and level overrides.
- 34 tests pass.

### Checked on the dev site (Browser pane)
- **Run 1** (TNR-9 reopened by API, no reason given): read the work item, its history, the record and past failures; recorded nothing, because nothing showed a cause. Correct for the evidence. Gaps found: no comment tool, and one claim dropped for an unknown citation. Both fixed. About $0.07.
- **Run 2** (TNR-9 done again, then reopened with a comment saying the README still says Node 18 in one section and misses the env file):
  - Read the work item, history, comments, record and past failures.
  - Proposed `record_outcome_signal` (reopened), with evidence quoting the comment and the task.
  - First Approve was refused: I have ADMINISTER but not ADMINISTER_PROJECTS on TNR. Fixed: Jira admins may approve too.
  - Approved in the panel. The timeline shows "Approved by", "Changed" and "Read back: 1 reopened of 9 docs outcomes. Supervised." Logs: `approved: true`, `record_outcome_signal ok`, status `done`, about $0.09.
- **Run 3** (TNR-8 taken over, after the review fixes): failed before any model call. The runtime's first queue push returned `400 Bad Request`. Jira also delivered the trigger twice: the second delivery hit the once-only key ("review already started"), so the duplicate guard works. The failed start no longer keeps its once-only key.
- **Run 4** (TNR-8 assigned to the agent again, then taken over by me): read the work item, history, comments and record. Answer: "reassigned … because the agent is on Probation for migration and Tenure's gate blocked it … the agent correctly left the item In Progress for human review". Recorded nothing, as scenario 6 expects. About $0.03.
- Model spend today: 3 runs that called the model, about $0.20.

### Open
- The one-off `400 Bad Request` on the first queue push (run 3). The next push worked. Reported to the coordinator for the runtime session.

### Not checked
- A `propose_level_change` approval on the site.
- The final answer text of run 2: the panel was still loading when I read it. The logs show the run finished.
- A rejection on the site (covered by scenario 7 in replay).

## 2026-11-12 — issue #21: evidence source (ADR 0009), reviewer config and golden scenarios

### Done
- ADR 0009: Jira-only evidence now (reopen and take-over events), Bitbucket later through the Provenance workspace, no GitHub.
- Vendored the shared agent runtime (`vendor/agent`) and the updated wrapper (`vendor/llm`) with the hub's sync script.
- `src/agent/reviewer.js`: the Outcome Reviewer's system prompt, policy (no write without a person) and config (Sonnet 5, 8 steps, 120k tokens, daily cap 50).
- `evals/scenarios.js`: 10 golden scenarios, replayed in `npm test` (32 tests in total). They cover: reopen for the same goal, scope change, third failure with a Probation proposal, mistaken reopen, take-over of stalled work, take-over caused by the gate, a rejected proposal, instructions hidden in a work item, a read outside the project, and no visible cause.
- New signal type `taken_over`.

### Not done
- **The scenario recordings are written by hand.** They state the behaviour we expect. No live model has run them yet, so there is no pass rate. Live evals need the coordinator's go-ahead (cost).
- The reviewer is not wired to the trigger or the UI yet (#10): no run starts on the site.

### Not checked on the site
- Nothing new runs on the site in this change. The deploy only proves the bundle still builds with `vendor/agent`.


## 2026-11-12 — issue #22, part 1: agent tools as plain functions (ADR 0008)

### Done
- `src/agent/tools.js`: six tools in the shared runtime's tool shape (name, description, effect, JSON schema, `run(args, ctx)`), built by `makeTools(deps)` so they test without Forge.
  - Read: `get_work_item`, `get_work_item_history`, `get_agent_record`, `list_past_failures`.
  - Write (approval gate): `record_outcome_signal` (with evidence, exactly once per tool call), `propose_level_change`.
- Ledger: an approved level overrides the computed one until the next outcome observed in Jira (ADR 0008). Work item tools only read the project the run is about. Signals can carry an ID and evidence.
- 8 new unit tests (27 in total).

### Not done (so #22 stays open)
- PR diff and commits, CI result, review comments, later reverts: wait on the code host choice (#21).
- Linked ADR pages: needs Confluence read scopes and a decision on search (#23).
- Wiring to the runtime, and the same tools behind the Rovo actions and MCP: after `vendor/agent` lands.

### Not checked on the site
- The ledger change is deployed with the next site batch. The gate and `check_autonomy` read levels through the same `record()`.


## 2026-11-12 — issue #4: README with judge steps

- `README.md`: what Tenure does, a 3-minute judge path (install, Load demo data, assign the migration and docs work items, try Done, reopen, Rovo Chat), the optional MCP setup, dev commands and a file map.
- Every judge step is something checked on the dev site in #1, #2, #3 and #20. A clean install from a sharing link by someone outside the squad is still to do (S4).

## 2026-11-12 — issue #3: one output per assignment (ADR 0007)

### Done
- Removed the app-side Sonnet 5 plan, the `tenure-jobs` queue and its consumer. The app makes no model calls until the agent runtime lands (#10, #22).
- Assignment to any agent posts one comment: level, record, the `check_autonomy` answer for finishing, and the gate warning.
- For the Tenure Test Agent the same comment says what the rule did: moved to Done when allowed, otherwise moved to In Progress and left for a person.
- The record card shows the last rule outcome instead of a plan.

### Checked on the dev site (Browser pane)
- Assigned TNR-8 (migration, Probation) and TNR-9 (docs, Trusted) to the test agent. Each got exactly one Tenure comment.
  - TNR-8: "denied … moved it to In Progress and left it for a person to review and close."
  - TNR-9: "allowed … finished it and moved it to Done."
- Jira's own agent session still shows on TNR-8 ("Tenure Test Agent is waiting for input").

## 2026-11-12 — issue #2: the autonomy gate is set up by Load demo data

### Done
- Load demo data has a fourth step: add the Tenure gate to every transition into a Done status in the TNR workflows. It skips transitions that already have it.
- How (found on the site, not in the docs):
  - `POST /rest/api/3/workflows` with `expand=values.transitions` reads the workflow.
  - `POST /rest/api/3/workflows/update` writes it back.
  - A Forge validator is stored as `ruleKey: forge:expression-validator` with `parameters: { key: <extension ARI of tenure-gate>, config: "", id: <uuid> }`.
  - The extension ARI comes from the calling module's `localId` with the module key swapped.
- If the user is not a Jira admin, the step fails on its own and shows the manual steps. The rest of the demo still loads.
- 3 new unit tests (18 in total).

### Checked on the dev site (Browser pane)
- Removed the gate from TNR's Done transition through the same API.
- Clicked Load demo data. It said "Tenure gate added to the Done transition" and created TNR-5 to TNR-7.
- The workflow has `Done: forge:expression-validator`. Moving TNR-1 to Done returned 400 with the Tenure message.

- After the review fixes, a second run said "Tenure gate already on the Done transition" (TNR-8 to TNR-10 created).
- The step only changes workflows that the TNR project alone uses (`GET /rest/api/3/workflow/{id}/projectUsages`). A shared workflow is left alone, and the manual steps are shown instead.

### Not checked
- A non-admin user, a shared workflow, and a team-managed project.

## 2026-11-12 — issue #20: check_autonomy scores the calling agent

### Done
- New optional `agentName` input on `check_autonomy`.
- Agent order: `agentAccountId`, then `agentName`, then the assignee only if it is an AI agent. A person assignee is never scored.
- With none of these, the answer is `require_review` with "Pass agentName".
- Names resolve to our test agent, to another Jira agent account with that display name, or to a name-only ledger ID (`name:claude code`) for agents outside Jira.
- The test agent prompt and `skill.md` now pass `agentName`. The log line shows the agent.
- 5 new unit tests (15 in total).

### Checked on the dev site
- Created TNR-4 (migration, assigned to me).
- In Rovo Chat with Tenure Test Agent, asked "May you run the migration for TNR-4?". Log: `tool check_autonomy TNR-4 action=migrate agent=Tenure Test Agent -> denied`. Before this fix, it scored my empty record and allowed it.

### Not checked
- `agentName` from an MCP client outside Rovo (#5 needs the admin toggle).

### Known gap
- Agents with no Jira account (e.g. Claude Code) get a name-only ledger ID. No signals reach it yet, so they stay Supervised with "not enough history" until real outcomes are wired in (#21).

## 2026-11-12 — issue #1: Rovo Chat check of get_mission_brief and report_run

### Checked on the dev site
- `forge deploy` works from the new standalone repo with `vendor/llm`.
- In Rovo Chat on TNR-3, with Tenure Test Agent selected:
  - "Give me the mission brief for TNR-3" returned the goal, the constraint ("Do not change production code."), the owner and a past failure (TNR-131, Copilot sent back on tests work).
  - "Check your autonomy to complete TNR-3, then report a run…": the log shows `check_autonomy TNR-3 action=complete -> allowed` and `report_run TNR-3 -> recorded`.
  - Rovo asked "Please review" before `report_run` (a CREATE action). I confirmed it.
  - The run comment was posted as the person who confirmed it, not as the app, because tools run as the calling user.
- The record card on TNR-3 now shows "Runs reported by agents" with the summary and tests.
- Each tool call now writes one line to `forge logs` (`tool <name> <key> action=… -> <result>`).

### Found
- In its first reply the agent said it was "at the Probation level" on TNR-3. No log line existed yet, so it may not have called `check_autonomy` and may have made this up. The later real call returned `allowed`.
- TNR-3 is assigned to a person. `check_autonomy` without `agentAccountId` scored the assignee, so in Rovo Chat the answer came from the person's (empty) record. Fixed in #20.

## 2026-11-12 — MVP session

### Done
- Registered the app (`forge register tenure`, Developer Space "Codegeist 2026"). App ID `47403e71-6558-40da-96bb-0002c29131d5`.
- Deployed to development and installed on Jira at `one-atlas-vzzq.atlassian.net`.
- Built:
  - ledger per agent and work type
  - signals: reopen within 14 days, completed
  - Tenure Test Agent (`rovo:agent`)
  - issue panel record card, plus a comment on assignment
  - `jira:workflowValidator` gate
  - `rovo:mcp` with `get_mission_brief`, `check_autonomy`, `report_run`
  - `skill/skill.md`
  - global page with "Load demo data"
- New ADRs:
  - 0005: spike result. Kill criterion met.
  - 0006: ledger in plain KVS keys, replacing the Custom Entities choice in 0003.
- 10 unit tests pass (`node --test apps/tenure/src/lib/*.test.js`, also picked up by the root `npm test`).

### Checked by hand on the dev site
- **Spike:** Tenure Test Agent is an assignable Jira user, `accountType: app`, `appType: agent`. The assignee field lacks `appType`, so the app looks it up (ADR 0005).
- **Load demo data:** created project TNR, the TNR-1 (migration), TNR-2 (docs) and TNR-3 (tests) work items, and history. The test agent is Probation on migration and Trusted on docs; Cursor (demo) and Copilot (demo) are seeded peers.
- **Assign TNR-1 (migration) to the test agent:**
  - The app commented with the record and the "denied" answer.
  - The test agent run posted a Sonnet 5 plan that respects the constraints, and moved the work item to In Progress.
  - It did not close the work item.
- **Record card on TNR-1:** shows "Tenure Test Agent · Probation", "2 reverted of 5 migration outcomes", the gate warning, recent outcomes and peers.
- **Validator:** added "Tenure autonomy gate" to TNR's Done transition by hand in the new workflow editor. Moving TNR-1 to Done as me returned 400: "Tenure: Tenure Test Agent is on Probation for migration work (2 reverted of 5 migration outcomes. Probation.) Reassign this work item to a person to close it."
- **Assign TNR-2 (docs) to the test agent:** `check_autonomy` allowed it, and the agent moved it to Done (before the validator was added; docs is not risky, so the gate allows it anyway). A "completed" signal was recorded.
- **Reopen:** moved TNR-2 from Done to Backlog. The app commented "Tenure recorded a reopen", and the docs record dropped from Trusted to Supervised ("1 reopened of 8 docs outcomes").
- **`check_autonomy` through Rovo:** Jira itself ran the Tenure Test Agent when TNR-1 was assigned. The agent called `check_autonomy` with `migrate`, got `denied`, quoted our reason and wrote the SQL as a draft for a person.

### Built but not checked on the site
- The external MCP endpoint, which needs an admin toggle (Admin → Apps → Sites → Connected apps → Tenure). Not turned on.
- The validator on a team-managed project (`projectTypes` includes it).
- The model fallback path (cap and timeout) on Forge. The shared wrapper unit-tests it.

### Not built
- Bitbucket merge check (ADR 0002 layer 3) and PR signals (merged, changes requested, reverted, build failed). Scoring already accepts these signal types.
- Tenure Reviewer agent and promotion proposals (PRD "Should").

### Next
1. Turn on the external MCP endpoint and call the three tools from Claude Code (demo step 3).
2. Automate adding the validator to TNR's workflow, or write it as judge step 2.
3. Decide whether to keep the app's own plan comment now that Jira runs the agent (two outputs per assignment).
4. Bitbucket merge check on a Premium trial workspace.

### Open questions
- Should the app's trigger run stop writing a plan and only move the work item, now that Rovo runs the agent itself?
