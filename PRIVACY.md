# Tenure privacy policy

Tenure is a Forge app built by an individual developer for Atlassian Codegeist 2026. This page says what data it keeps, where, and for how long.

## Where data is stored

- All data stays in Atlassian: Forge hosted storage on your site's Forge installation.
- The app declares no external egress. It sends nothing to servers outside Atlassian.
- AI calls go through Forge LLMs, which Atlassian hosts.

## What Tenure stores

Tenure stores personal data about Jira and Bitbucket users:

- Atlassian account IDs and display names of agents, approvers and assignees.
- Text from Jira that its agents read (summaries, descriptions and comments) in run message histories, and the agents' answers.
- Trust ledger signals, with notes, evidence and who approved them, plus approval and rejection reasons (up to 500 characters).
- Bitbucket pull request records: author, branch, URL, and the work item key taken from the title.

## How long it keeps data

- Trust ledger, run records and run message histories: until the app is uninstalled.
- Run trace events: 90 days.
- Bitbucket pull request records: 180 days. Delivery dedupe keys: 30 days.

After Tenure is uninstalled, Atlassian handles its Forge storage under the Forge data retention rules.

## Inbound data

An optional Bitbucket webhook (a Forge web trigger) receives pull request events. Each request must be signed with a per-repository secret.

## Contact

Questions or deletion requests: open an issue at https://github.com/jwlai-cloud/tenure/issues.
