# Tenure privacy policy

Tenure is a Forge app built by an individual developer for Atlassian Codegeist 2026. This page says what data it keeps, where, and for how long.

## Where data goes

- Data is stored in Forge hosted storage for your site's installation.
- The app declares no external egress. It sends nothing to servers outside Atlassian.
- When an agent runs, Jira text it reads (summaries, descriptions and comments) is sent to Forge LLMs, Atlassian's hosted AI models.

## What Tenure stores

Tenure stores personal data about Jira and Bitbucket users:

- Atlassian account IDs and display names of agents, approvers, assignees and reviewers.
- Run message histories: the Jira text agents read, and the agents' answers.
- Trust ledger signals, with notes, evidence and who approved them. Bitbucket "changes requested" signals include the reviewer's name and account ID.
- Approval, rejection and cancel records: who decided, when, and the reason (up to 500 characters).
- Run reports sent by agents: a summary (up to 1,000 characters), a PR link, tests run, and the reporter's account ID. The last 10 per work item are kept.
- Bitbucket pull request records: author, branch, URL, and the work item key taken from the title.
- Bitbucket setup: repository name, linked Jira project keys, and a per-repository webhook secret (kept in Forge's secret storage).

## How long it keeps data

| Data | Kept |
|---|---|
| Trust ledger | The last 200 signals per agent and work type, until the app is uninstalled |
| Run records, run message histories, run reports | Until the app is uninstalled |
| Bitbucket setup and webhook secret | Until the app is uninstalled |
| Approval, rejection and cancel records | 30 days |
| Run trace events | 90 days |
| Bitbucket pull request records | 180 days |
| Webhook delivery dedupe keys | 30 days |

Forge logs can include account IDs, agent names, repository names and PR numbers. Atlassian sets how long Forge logs are kept.

After Tenure is uninstalled, Atlassian handles its Forge storage under the Forge data retention rules.

## Inbound data

An optional Bitbucket webhook (a Forge web trigger) receives pull request events. Each request must be signed with the repository's secret, or it is refused.

## Contact

Questions or deletion requests: open an issue at https://github.com/jwlai-cloud/tenure/issues.
