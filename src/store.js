// The ledger (ADR 0003, changed by ADR 0006): plain Forge KVS keys, Jira side only.
// One key per agent + work type holds that pair's signals; one key lists all pairs.
import { kvs, WhereConditions } from '@forge/kvs';
import { score, effectiveLevel } from './lib/score.js';

const pairKey = (agentId, workType) => `led:${agentId}:${workType}`;
// The approved level has its own key, so it never races with signal writes on the ledger key.
const overrideKey = (agentId, workType) => `ovr:${agentId}:${workType}`;
const MAX_SIGNALS = 200; // ponytail: older signals dropped; score only reads the last 20.

export async function addSignal({ agentId, agentName, workType, type, issueKey, note, id, evidence, source, approvedBy, at = new Date().toISOString() }) {
  const key = pairKey(agentId, workType);
  const rec = (await kvs.get(key)) ?? { agentId, agentName, workType, signals: [] };
  // Same signal for the same work item twice in a minute = duplicate trigger delivery.
  // Without an ID: the same signal for the same work item twice in a minute is a duplicate trigger
  // delivery. With an ID, the ID alone decides (two reviewers can request changes in the same minute).
  if (!id && rec.signals.some((s) => s.type === type && s.issueKey === issueKey && Math.abs(Date.parse(s.at) - Date.parse(at)) < 60_000)) return rec;
  if (id && rec.signals.some((s) => s.id === id)) return rec; // retried agent tool call
  rec.agentName = agentName || rec.agentName;
  rec.signals = [...rec.signals, { type, issueKey, note, at, ...(id ? { id } : {}), ...(evidence ? { evidence } : {}), ...(source ? { source } : {}), ...(approvedBy ? { approvedBy } : {}) }].slice(-MAX_SIGNALS);
  await kvs.set(key, rec);
  // ponytail: read-change-write of the pair list, no lock. Fine at hackathon volume.
  const pairs = (await kvs.get('pairs')) ?? [];
  if (!pairs.some((p) => p.agentId === agentId && p.workType === workType)) await kvs.set('pairs', [...pairs, { agentId, agentName, workType }]);
  return rec;
}

// -> { agentId, agentName, workType, signals, level, samples, rate, counts, enoughHistory }
export async function record(agentId, workType) {
  const rec = (await kvs.get(pairKey(agentId, workType))) ?? { agentId, workType, signals: [] };
  const override = await kvs.get(overrideKey(agentId, workType));
  return { ...rec, ...effectiveLevel(score(rec.signals), override, rec.signals) };
}

// Set by an approved propose_level_change call. `id` is the tool call's idempotency key:
// a retried call with the same id changes nothing, even if the override has since ended.
export async function setLevelOverride(agentId, workType, { level, reason, by = null, id = null, at = new Date().toISOString() }) {
  const key = overrideKey(agentId, workType);
  const existing = await kvs.get(key);
  if (!(id && existing?.id === id)) await kvs.set(key, { level, reason, by, id, at });
  return record(agentId, workType);
}

export async function allRecords() {
  const pairs = (await kvs.get('pairs')) ?? [];
  return Promise.all(pairs.map((p) => record(p.agentId, p.workType)));
}

// Removes an agent's records and any lead-approved levels on them, so "Load demo data" starts clean (S7).
export async function clearAgent(agentId, store = kvs) {
  const pairs = (await store.get('pairs')) ?? [];
  for (const p of pairs.filter((x) => x.agentId === agentId)) await store.delete(pairKey(p.agentId, p.workType));
  // Approved levels can exist on a work type with no signals (not in `pairs`), so find them by prefix.
  let cursor;
  do {
    let q = store.query().where('key', WhereConditions.beginsWith(overrideKey(agentId, ''))).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results ?? []) await store.delete(r.key);
    cursor = page.nextCursor;
  } while (cursor);
  await store.set('pairs', pairs.filter((x) => x.agentId !== agentId));
}

export const getDoneAt = (issueId) => kvs.get(`done:${issueId}`);
export const setDoneAt = (issueId, at) => (at ? kvs.set(`done:${issueId}`, at) : kvs.delete(`done:${issueId}`));
export const getRun = (issueKey) => kvs.get(`run:${issueKey}`);
export const setRun = (issueKey, run) => kvs.set(`run:${issueKey}`, run);
export const getMeta = (k) => kvs.get(`meta:${k}`);
export const setMeta = (k, v) => kvs.set(`meta:${k}`, v);
export { kvs };
