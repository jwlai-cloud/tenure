// The Outcome Reviewer on Forge (issue #10): the shared agent runtime with Tenure's tools.
// Runs start from the Jira trigger; each step is a queue job; a project admin approves writes.
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import api, { route } from '@forge/api';
import { createAgent, timelineRows } from '@codegeist/agent';
import { makeTools } from './tools.js';
import { reviewerConfig, reviewGoal } from './reviewer.js';
import { jira } from '../atlassian.js';
import * as store from '../store.js';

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

export const reviewer = createAgent({
  ...reviewerConfig(Object.values(makeTools({ jira, route, store })), { canApprove }),
  chat,
  kvs,
  api,
  queue: new Queue({ key: 'agent-steps' }),
});

const runsKey = (issueKey) => `reviews:${issueKey}`;

// input: { issueKey, agentId, agentName, workType, event: 'reopened' | 'taken_over' }
export async function startReview(input) {
  const { runId } = await reviewer.start({ goal: reviewGoal(input), input });
  // ponytail: read-change-write list of the last 5 runs per work item, no lock.
  const ids = (await kvs.get(runsKey(input.issueKey))) ?? [];
  await kvs.set(runsKey(input.issueKey), [runId, ...ids].slice(0, 5));
  return runId;
}

// The latest reviews of one work item, as timeline views for the record card.
export async function reviewsFor(issueKey, limit = 2) {
  const ids = ((await kvs.get(runsKey(issueKey))) ?? []).slice(0, limit);
  const views = [];
  for (const runId of ids) {
    const run = await reviewer.get(runId);
    if (run) views.push({ runId, event: run.input?.event ?? null, ...timelineRows(run, await reviewer.trace(runId)), answer: run.answer ?? null });
  }
  return views;
}

// A run belongs to a work item if it is in that item's list. Guards approve/reject by run ID.
export async function runBelongsTo(issueKey, runId) {
  return ((await kvs.get(runsKey(issueKey))) ?? []).includes(runId);
}
