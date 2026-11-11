# 0003. Store the ledger in Forge Custom Entities

Date: 2026-11-11
Status: Accepted

## Context

The ledger holds agent runs, PR events and signals, and an aggregate score per agent per work type. Reads are "this agent, this work type" and "all agents, one work type". Volume in the hackathon is hundreds of rows. Forge SQL exists but we found no GA announcement. Custom Entities support indexed queries with documented limits (value up to 240 KiB, 1,000 requests per second per install).

## Decision

Use Forge KVS Custom Entities:

- `signal` entity, indexed by `agentId + workType` and by `prId`
- `score` entity, one per `agentId + workType`, recomputed on each new signal

## Alternatives considered

- **Forge SQL.** Better for ad-hoc aggregation, but status unconfirmed and no query we need is beyond Custom Entities at this volume.
- **Plain KVS keys.** No indexed queries, so listing all agents for a work type means scanning.

## Consequences

- Recompute is O(signals for one agent and work type). Ceiling: fine to thousands of signals per pair; move to Forge SQL if a real customer has more.
