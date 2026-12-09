// The Outcome Reviewer on Forge (issue #10): the shared agent runtime with Tenure's tools.
// Runs start from the Jira trigger; each step is a queue job; a project admin approves writes.
import { chat } from '@forge/llm';
import { kvs, WhereConditions } from '@forge/kvs';
import { Queue } from '@forge/events';
import api, { route } from '@forge/api';
import { createAgent, timelineRows } from '@codegeist/agent';
import { makeTools } from './tools.js';
import { makeFrontDoor } from './frontdoor.js';
import { reviewerConfig, reviewGoal } from './reviewer.js';
import { briefConfig, briefGoal } from './briefer.js';
import { jira } from '../atlassian.js';
import * as store from '../store.js';
import { fallbackFor } from '../lib/fallback.js';
import { UNREVIEWED_REOPEN } from '../lib/score.js';
import { addComment } from '../atlassian.js';
import { waitingForQueue, needsFallbackCheck } from '../lib/agent.js';
import { claimViews, failureOnly } from '../lib/brief.js';

// Both runs start from Jira triggers (55 s), so the first queue push may wait longer than a resolver could.
const PUSH_RETRIES_MS = [2000, 5000, 15000];

// Approving changes an agent's standing, so only a project admin or a Jira admin may.
// (On the dev site the project lead and site admin has ADMINISTER but not ADMINISTER_PROJECTS.)
// This runs inside the approve/reject resolver, where asUser() is the person clicking.
export const mayApprove = (perms) => perms?.ADMINISTER_PROJECTS?.havePermission === true || perms?.ADMINISTER?.havePermission === true;

async function canApprove({ run }) {
  const projectKey = String(run.input?.issueKey ?? '').split('-')[0];
  if (!projectKey) return false;
  try {
    const p = await jira(api.asUser(), route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS,ADMINISTER`);
    return mayApprove(p?.permissions);
  } catch (e) {
    console.warn(`permission check failed: ${e.message}`);
    return false;
  }
}

const tools = makeTools({ jira, route, store });

// Rovo actions and rovo:mcp use the same read tools, as the calling user.
export const frontDoor = makeFrontDoor(tools);

export const reviewer = createAgent({
  ...reviewerConfig(Object.values(tools), { canApprove }),
  chat,
  kvs,
  api,
  queue: new Queue({ key: 'agent-steps' }),
});

// The mission brief agent (#23). Same queue; agentStep sends each job to the agent named in it.
export const briefer = createAgent({
  ...briefConfig(Object.values(tools)),
  chat,
  kvs,
  api,
  queue: new Queue({ key: 'agent-steps' }),
});

// One brief per assignment (`onceKey`, e.g. the changelog ID). Runs from a trigger: asApp only.
// Skipped when the same agent already has a brief that is running or finished.
export async function startBrief({ issueKey, agentId, agentName }, onceKey) {
  const prev = await kvs.get(`brief:${issueKey}`).catch(() => null);
  if (prev?.agentId === agentId) {
    const run = await briefer.get(prev.runId).catch(() => null);
    if (run && ['queued', 'running', 'done'].includes(run.status)) return null;
  }
  const key = `brief-once:${issueKey}:${onceKey}`;
  try {
    await kvs.set(key, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
  } catch {
    return null; // duplicate delivery
  }
  try {
    const { runId } = await briefer.start({ goal: briefGoal({ issueKey, agentName }), input: { issueKey, projectOnly: true }, pushRetryDelaysMs: PUSH_RETRIES_MS });
    await kvs.set(`brief:${issueKey}`, { runId, agentId });
    return runId;
  } catch (e) {
    await kvs.delete(key).catch(() => {}); // let a later delivery try again
    throw e;
  }
}

// The latest agent-written brief for a work item, if it was written for `assigneeId`: claims with
// the IDs they cite. Never throws: the rule-built brief must still work.
export async function latestBrief(issueKey, assigneeId) {
  try {
    let stored = await kvs.get(`brief:${issueKey}`);
    // ponytail: briefs stored before agentId was kept are a bare run ID; treat them as current. Drop after the next demo reset.
    if (typeof stored === 'string') stored = { runId: stored, agentId: assigneeId };
    if (!stored?.runId || stored.agentId !== assigneeId) return null;
    const run = await briefer.get(stored.runId);
    if (!run) return null;
    return {
      status: run.status,
      waiting: waitingForQueue(run),
      at: run.createdAt ?? null,
      summary: run.answer?.summary ?? null,
      claims: claimViews(run.answer),
      summaryFailed: failureOnly(run.answer),
    };
  } catch (e) {
    console.warn(`brief for ${issueKey} could not be read: ${e.message}`);
    return null;
  }
}

const onceKey_ = (input, onceKey) => `review-once:${input.issueKey}:${onceKey}`;

// One key per run, listed by prefix: no shared list to race on. Run IDs sort newest first.
const runKey = (issueKey, runId) => `reviews:${issueKey}:${runId}`;

// input: { issueKey, agentId, agentName, workType, event: 'reopened' | 'taken_over' }
// `onceKey` names the event; a second delivery of the same event starts nothing.
// -> runId, or null when this event already has a review.
export async function startReview(input, onceKey) {
  try {
    await kvs.set(onceKey_(input, onceKey), true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
  } catch (e) {
    console.log(`review already started for ${input.issueKey} ${onceKey}: ${e.message}`);
    return null;
  }
  let runId;
  try {
    // If the queue refuses every push, the run stays queued and agentSweep pushes it later; start still
    // throws on other errors (e.g. storage), and then the caller falls back.
    ({ runId } = await reviewer.start({ goal: reviewGoal(input), input, pushRetryDelaysMs: PUSH_RETRIES_MS }));
  } catch (e) {
    await kvs.delete(onceKey_(input, onceKey)).catch(() => {}); // let a later delivery try again
    throw e;
  }
  await kvs.set(runKey(input.issueKey, runId), { at: new Date().toISOString(), event: input.event }).catch((e) => console.warn(`could not list run ${runId}: ${e.message}`));
  return runId;
}

async function runIds(issueKey, limit) {
  const res = await kvs.query().where('key', WhereConditions.beginsWith(`reviews:${issueKey}:`)).limit(limit).getMany();
  const ids = res.results.map((r) => r.key.slice(`reviews:${issueKey}:`.length));
  // ponytail: runs started before the per-run keys sit in one list key. Drop this after the next demo reset.
  const legacy = (await kvs.get(`reviews:${issueKey}`)) ?? [];
  return [...new Set([...ids, ...legacy])].sort().slice(0, limit); // run IDs sort newest first
}

// The latest reviews of one work item, as timeline views for the record card.
export async function reviewsFor(issueKey, limit = 2) {
  const views = [];
  for (const runId of await runIds(issueKey, limit)) {
    const run = await reviewer.get(runId);
    if (run) views.push({ runId, event: run.input?.event ?? null, ...timelineRows(run, await reviewer.trace(runId)), answer: run.answer ?? null, summaryFailed: failureOnly(run.answer), waiting: waitingForQueue(run) });
  }
  return views;
}

// A run belongs to a work item if it was started for it. Guards approve/reject by run ID.
export async function runBelongsTo(issueKey, runId) {
  return Boolean(await kvs.get(runKey(issueKey, runId))) || ((await kvs.get(`reviews:${issueKey}`)) ?? []).includes(runId);
}

// After each step: a review that ended without an answer gets a comment and records no penalty (#8, S5).
// The once-only key is released if the work fails, and the error is rethrown so the queue retries.
// A retried signal is a no-op: addSignal dedupes the same type, item and time.
export async function afterStep(runId) {
  if (!runId) return;
  const run = await reviewer.get(runId);
  if (!run || !['stopped', 'failed'].includes(run.status)) return;
  const verdict = (await reviewer.trace(runId)).find((e) => e.kind === 'tool' && e.tool === 'record_verdict' && e.ok)?.args?.cause ?? null;
  const f = fallbackFor(run, verdict);
  if (!f) return;
  const key = `review-fallback:${runId}`;
  try {
    await kvs.set(key, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
  } catch {
    return; // already done
  }
  try {
    const i = run.input;
    // No penalty without a review (S5), but the reopened work stops counting as a clean completion.
    if (f.voidCompletion) await store.addSignal({ agentId: i.agentId, agentName: i.agentName, workType: i.workType, type: UNREVIEWED_REOPEN, issueKey: i.issueKey, note: 'Reopened; not reviewed', ...(i.eventAt ? { at: i.eventAt } : {}) });
    await addComment(api.asApp(), i.issueKey, [[f.comment]]);
  } catch (e) {
    await kvs.delete(key).catch(() => {});
    throw e;
  }
}

// Five-minute scheduled trigger: re-push runs whose queue push failed or whose step job was lost.
// One sweep per agent name; one failing must not stop the other.
export async function sweepAll() {
  for (const [name, a] of [['reviewer', reviewer], ['mission-brief', briefer]]) {
    try {
      const out = await a.sweep();
      if (out?.pushed || out?.failed) console.log(`sweep ${name}: ${JSON.stringify(out)}`);
    } catch (e) {
      console.error(`sweep ${name} failed: ${e.message}`);
    }
  }
  // A review the sweep failed (queue down, step timing out) gets the same fallback as one that
  // failed in a step. afterStep is idempotent, so runs it already handled are skipped.
  try {
    for (const run of await reviewer.list({ limit: 20 })) {
      if (needsFallbackCheck(run)) await afterStep(run.id).catch((e) => console.error(`fallback for ${run.id} failed: ${e.message}`));
    }
  } catch (e) {
    console.error(`sweep fallback check failed: ${e.message}`);
  }
}
