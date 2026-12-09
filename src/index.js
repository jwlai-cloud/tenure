import Resolver from '@forge/resolver';

import { asUser, assertJiraAdmin } from './atlassian.js';
import { allRecords, getRun } from './store.js';
import { summary } from './lib/score.js';
import * as t from './tenure.js';
import { demoProject, demoHistory, demoIssues, demoGate, demoKey } from './demo.js';
import { gateKeyFrom } from './lib/gate.js';

import { reviewer, briefer, reviewsFor, runBelongsTo, frontDoor, afterStep, latestBrief, sweepAll } from './agent/index.js';

import { onBitbucket, handleBitbucket, bitbucketSetup } from './webhook.js';

export { onBitbucket };
export const tenureJob = async (event) => {
  const body = event?.body ?? event;
  if (body?.type === 'bitbucket') return handleBitbucket(body);
  console.warn(`unknown job type ${body?.type}`);
};

const resolver = new Resolver();

const issueKeyOf = (context) => {
  const key = context.extension?.issue?.key ?? context.extension?.issue?.id;
  if (!key) throw new Error('No work item in context.');
  return key;
};

const card = (rec, workType) => rec && { agentId: rec.agentId, agentName: rec.agentName, level: rec.level, samples: rec.samples, enoughHistory: rec.enoughHistory, summary: summary(rec, workType), recent: rec.signals.slice(-5).reverse() };

resolver.define('getPanel', async ({ context }) => {
  // Read as the user so the panel shows only what they can see.
  const { issue, workType, agent, rec } = await t.issueRecord(asUser(), issueKeyOf(context));
  return {
    issueKey: issue.key,
    workType,
    assignee: issue.assignee,
    record: agent?.isAgent ? card(rec, workType) : null,
    peers: (await t.peers(workType)).map((r) => ({ agentName: r.agentName, level: r.level, samples: r.samples, summary: summary(r, workType) })),
    run: await getRun(issue.key),
    reviews: await reviewsFor(issue.key),
    brief: await latestBrief(issue.key, issue.assignee?.accountId),
  };
});

// Approve or reject one proposed write of a review. The runtime checks canApprove (project admin)
// with the account ID from the Forge context, never from the payload.
const decide = (action) => async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  const runId = String(payload.runId);
  if (!(await runBelongsTo(issueKey, runId))) throw new Error('This review does not belong to this work item.');
  try {
    await reviewer[action](runId, String(payload.callId), { accountId: context.accountId, ...(payload.reason ? { reason: String(payload.reason).slice(0, 500) } : {}) });
  } catch (e) {
    throw new Error(/not allowed/.test(e.message) ? 'Only a project admin or a Jira admin can approve or reject this.' : e.message);
  }
  return reviewsFor(issueKey);
};
resolver.define('approveReview', decide('approve'));
resolver.define('rejectReview', decide('reject'));

resolver.define('bitbucketSetup', async ({ payload }) => bitbucketSetup({ projectKey: String(payload?.projectKey ?? (await demoKey())).toUpperCase(), repo: payload?.repo, rotate: payload?.rotate === true }));

resolver.define('getHome', async () => ({
  records: (await allRecords()).map((r) => ({ ...card(r, r.workType), workType: r.workType })),
  projectKey: await demoKey(),
}));

// Load demo data replaces the site's demo records and history, so only a Jira admin may run it (S7).
const ADMIN_ONLY = 'Only Jira admins can load demo data.';
resolver.define('demoProject', async ({ context }) => { await assertJiraAdmin(ADMIN_ONLY); return demoProject({ accountId: context.accountId }); });
resolver.define('demoHistory', async () => { await assertJiraAdmin(ADMIN_ONLY); return demoHistory(); });
resolver.define('demoIssues', async () => { await assertJiraAdmin(ADMIN_ONLY); return demoIssues(); });
resolver.define('demoGate', async ({ context }) => {
  await assertJiraAdmin(ADMIN_ONLY);
  const gateKey = gateKeyFrom(context.localId);
  if (!gateKey.endsWith('/static/tenure-gate')) throw new Error(`Cannot work out the gate's ID from ${context.localId}.`);
  return demoGate({ gateKey });
});

export const handler = resolver.getDefinitions();

// One function behind the five Rovo/MCP tools. Runs with the calling user's permissions.
export async function actions(payload, context) {
  const moduleKey = payload?.context?.moduleKey ?? context?.moduleKey ?? '';
  const issueKey = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) return { error: 'Give a Jira work item key, e.g. TNR-1.' };
  try {
    let tool;
    let result;
    // Route by module key. Without one (older Rovo payloads), fall back to the inputs.
    const route_ = moduleKey
      ? ['get-work-item-history', 'get-work-item-comments', 'check-autonomy', 'report-run', 'get-mission-brief'].find((k) => moduleKey.includes(k))
      : payload.action ? 'check-autonomy' : payload.summary ? 'report-run' : 'get-mission-brief';
    if (!route_) {
      console.warn(`unknown action module ${moduleKey}`);
      return { error: 'Unknown Tenure action.' };
    }
    if (route_ === 'get-work-item-history' || route_ === 'get-work-item-comments') {
      tool = route_.replaceAll('-', '_');
      result = await frontDoor.call(tool, { key: issueKey }, asUser());
    } else if (route_ === 'check-autonomy') {
      tool = 'check_autonomy';
      result = await t.checkAutonomy(asUser(), { issueKey, action: payload.action, agentAccountId: payload.agentAccountId, agentName: payload.agentName });
    } else if (route_ === 'report-run') {
      tool = 'report_run';
      result = await t.reportRun(asUser(), { ...payload, issueKey }, context?.principal?.accountId ?? payload?.context?.accountId);
    } else {
      tool = 'get_mission_brief';
      // The rule-built brief always; the agent-written, cited brief when one has run (#23).
      const ruleBrief = await frontDoor.brief(issueKey, asUser()); // as the caller: fails if they can't see the item
      const assignee = ruleBrief.owners?.find((o) => o.role === 'assignee');
      result = { ...ruleBrief, agentBrief: assignee?.isAgent ? await latestBrief(issueKey, assignee.accountId) : null };
    }
    // One line per tool call, so a Rovo or MCP session can be traced in `forge logs`.
    console.log(`tool ${tool} ${issueKey} action=${payload.action ?? '-'} agent=${result.agent ?? '-'} -> ${result.decision ?? result.level ?? (result.recorded ? 'recorded' : 'ok')}`);
    return result;
  } catch (e) {
    console.error(`action ${moduleKey || '(no module key)'} failed: ${e.message}`);
    return { error: e.status === 404 ? `${issueKey} not found or you cannot see it.` : e.badArgs ? e.message : 'Tenure could not answer. Try again.' };
  }
}

export const validate = (args) => t.validate(args);
export const agentStep = async (event, context) => {
  if ((event?.body ?? event)?.agent === 'mission-brief') return briefer.step(event, context);
  const out = await reviewer.step(event, context);
  await afterStep((event?.body ?? event)?.runId); // throws on failure, so the queue retries
  return out;
};
export const onIssueEvent = (event) => t.onIssueEvent(event);
export const agentSweep = () => sweepAll();


