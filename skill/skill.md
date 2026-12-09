---
name: tenure
description: Before risky steps on Jira-tracked work, ask Tenure whether you may do them, and follow the answer. Use when you work on a Jira work item and are about to open a PR, merge, run a migration, deploy, or close the work item.
---

# Tenure: earned autonomy

Tenure keeps a track record for each AI agent per kind of work (migration, docs, tests, ...). From that record it gives you a level: **Probation**, **Supervised** or **Trusted**. Your level decides what you may do without a person.

Tenure is a Forge app on Jira. Its tools are available in Rovo, and to outside agents at `https://mcp.atlassian.com/forge/47403e71-6558-40da-96bb-0002c29131d5` once an org admin turns on "Expose tools via external MCP endpoint" in the app's settings (Admin → Apps → Connected apps → Tenure).

## Rules

1. **Before you start** work on a Jira work item, call `get_mission_brief` with its key. Read the goal, the constraints and `pastFailures`. Do not repeat a past failure.
2. **Before each risky step**, call `check_autonomy` with the work item key, your name as `agentName` (e.g. `Claude Code`) and the step:
   - `open_pr`: open a pull request
   - `merge`: merge it
   - `migrate`: change a database schema or data
   - `deploy`: release to an environment
   - `complete`: move the work item to Done
3. **Follow the answer.** Do not argue with it or retry with a different action name.
   - `allowed`: go ahead.
   - `require_review`: do the work as a draft (draft PR, unapplied script) and ask a person to review it. Do not merge or close.
   - `denied`: do not do it. Tell the person why, quoting `reason`, and hand the work back.
4. **If you need to know why** past work was reopened or taken over, `get_work_item_history` and `get_work_item_comments` read a work item's changes and comments.
5. **When you finish**, call `report_run` with a one or two sentence summary, the PR link, the tests you ran and your name as `agentName`. When a person closes the work item, that completion counts toward your record, and a reopen within 14 days is reviewed against it.

## Why

Tenure blocks the move to Done in Jira for agents on Probation, whatever you do. At merge time it only advises, through `check_autonomy`. Asking first saves you a blocked step and keeps your record clean. Reverts and reopens lower your level. Clean work raises it.

## Example

```
check_autonomy({ issueKey: "TNR-1", agentName: "Tenure Test Agent", action: "migrate" })
→ { decision: "denied", level: "Probation", workType: "migration",
    reason: "On probation for migration work: you may not migrate. Open a draft PR and hand it to a human.",
    record: "2 reverted of 5 migration outcomes. Probation." }
```
