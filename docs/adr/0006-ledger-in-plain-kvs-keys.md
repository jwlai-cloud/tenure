# 0006. Keep the ledger in plain Forge KVS keys on the Jira installation

Date: 2026-11-12
Status: Accepted. Replaces the storage choice in ADR 0003.

## Context

ADR 0003 picked Custom Entities with indexes on `agentId + workType` and `prId`. Since then:

- DDG found that Forge storage is split per Atlassian app (DDG ADR 0005). Tenure is installed on Jira only. Its trigger, validator, issue panel, global page, queue consumer and Rovo actions all run in that one installation. On the dev site they all read the same storage.
- Custom Entity indexes take at least 5 minutes to build after the first deploy, and install is blocked until they finish (DDG ADR 0004).
- The reads we need are "one agent, one work type" and "all records". At hackathon volume (hundreds of signals) neither needs an index.

## Decision

- `led:<agentId>:<workType>` holds `{ agentId, agentName, workType, signals: [...] }`. It keeps the last 200 signals. The score reads the last 20.
- `pairs` lists every agent and work type pair, for the home page and for peers on the same work type.
- The score is computed on read (`lib/score.js`), not stored.
- `done:<issueId>` remembers when an agent's work item reached Done, for the 14-day reopen rule.
- `run:<issueKey>` holds the last test agent plan and reported runs.
- PR signals (`prId`) come with the Bitbucket merge check, which is not built.

## Alternatives considered

- **Custom Entities (ADR 0003).** Indexed, but slower first deploy and more code, with no query we need yet.
- **Jira properties (DDG ADR 0005).** Only needed when two products share data. Tenure has one product.

## Consequences

- The writes to `pairs` and `led:` are read, change, write with no lock. Two signals for one pair in the same second can lose one. Fine for a demo; use a KVS transaction or Custom Entities when real traffic arrives.
- Adding a Confluence module later (for example the weekly review page) needs a product API for any data it shares, not Forge storage.
