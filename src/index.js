import Resolver from '@forge/resolver';
import { asUser } from './atlassian.js';
import { allRecords, getRun, getMeta } from './store.js';
import { summary } from './lib/score.js';
import * as t from './tenure.js';
import { demoProject, demoHistory, demoIssues, demoGate, PROJECT_KEY } from './demo.js';
import { gateKeyFrom } from './lib/gate.js';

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
  };
});

resolver.define('getHome', async () => ({
  records: (await allRecords()).map((r) => ({ ...card(r, r.workType), workType: r.workType })),
  testAgent: await getMeta('testAgent'),
  lastAssignee: await getMeta('lastAssignee'),
  projectKey: PROJECT_KEY,
}));

resolver.define('demoProject', ({ context }) => demoProject({ accountId: context.accountId }));
resolver.define('demoHistory', () => demoHistory());
resolver.define('demoIssues', () => demoIssues());
resolver.define('demoGate', async ({ context }) => {
  const gateKey = gateKeyFrom(context.localId);
  if (!gateKey.endsWith('/static/tenure-gate')) throw new Error(`Cannot work out the gate's ID from ${context.localId}.`);
  return demoGate({ gateKey });
});

export const handler = resolver.getDefinitions();

// One function behind the three MCP tools. Runs with the calling user's permissions.
export async function actions(payload, context) {
  const moduleKey = payload?.context?.moduleKey ?? context?.moduleKey ?? '';
  const issueKey = String(payload?.issueKey ?? payload?.context?.jira?.issueKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(issueKey)) return { error: 'Give a Jira work item key, e.g. TNR-1.' };
  try {
    let tool;
    let result;
    if (moduleKey.includes('check-autonomy') || payload.action) {
      tool = 'check_autonomy';
      result = await t.checkAutonomy(asUser(), { issueKey, action: payload.action, agentAccountId: payload.agentAccountId, agentName: payload.agentName });
    } else if (moduleKey.includes('report-run') || payload.summary) {
      tool = 'report_run';
      result = await t.reportRun(asUser(), { ...payload, issueKey }, context?.principal?.accountId ?? payload?.context?.accountId);
    } else {
      tool = 'get_mission_brief';
      result = await t.getMissionBrief(asUser(), issueKey);
    }
    // One line per tool call, so a Rovo or MCP session can be traced in `forge logs`.
    console.log(`tool ${tool} ${issueKey} action=${payload.action ?? '-'} agent=${result.agent ?? '-'} -> ${result.decision ?? result.level ?? (result.recorded ? 'recorded' : 'ok')}`);
    return result;
  } catch (e) {
    console.error(`action ${moduleKey} failed: ${e.message}`);
    return { error: e.status === 404 ? `${issueKey} not found or you cannot see it.` : 'Tenure could not answer. Try again.' };
  }
}

export const validate = (args) => t.validate(args);
export const onIssueEvent = (event) => t.onIssueEvent(event);

export async function runJob(event) {
  const body = event.body ?? {};
  if (body.type === 'run') return void (await t.runTestAgent(body.issueId));
  console.warn(`unknown job type: ${body.type}`);
}

