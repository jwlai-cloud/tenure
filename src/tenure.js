// Tenure's Jira-side operations: record lookups, signals from Jira events, the test agent run,
// the workflow gate and the three MCP tools. Everything here runs in the Jira installation,
// so it all shares one Forge storage (ADR 0006).
import { chat } from '@forge/llm';
import { Queue } from '@forge/events';
import { createLlm, MODELS } from '@codegeist/llm';
import { asApp, route, jira, getIssue, addComment, adfText } from './atlassian.js';
import { addSignal, record, allRecords, getDoneAt, setDoneAt, setRun, getRun, getMeta, setMeta, kvs } from './store.js';
import { workTypeOf, decide, blocksDone, summary, isReopen } from './lib/score.js';
import { missionBrief } from './lib/brief.js';
import { pickAgent, nameId } from './lib/agent.js';

export const TEST_AGENT_NAME = 'Tenure Test Agent';
const llm = createLlm({ chat, store: kvs, dailyCap: 50 });
const queue = new Queue({ key: 'tenure-jobs' });
export const enqueue = (body) => queue.push({ body });

// The issue's assignee field has accountType but no appType. Only the assignable-user
// search returns appType, so look it up there for app accounts (ADR 0005). Cached per account.
async function withAppType(client, issue) {
  const a = issue.assignee;
  if (!a || a.accountType !== 'app' || a.appType) return issue;
  const key = `appType:${a.accountId}`;
  let appType = await getMeta(key);
  if (!appType) {
    const users = await jira(client, route`/rest/api/3/user/assignable/search?issueKey=${issue.key}&accountId=${a.accountId}`);
    appType = users?.find((u) => u.accountId === a.accountId)?.appType ?? 'unknown';
    await setMeta(key, appType);
  }
  issue.assignee = { ...a, appType, isAgent: appType === 'agent' };
  return issue;
}

export const getIssueWithAgent = async (client, idOrKey) => withAppType(client, await getIssue(client, idOrKey));

// -> { issue, workType, agent, rec } where agent/rec are null if no agent is assigned.
export async function issueRecord(client, idOrKey, agentAccountId) {
  const issue = await getIssueWithAgent(client, idOrKey);
  const workType = workTypeOf(issue);
  const agent = agentAccountId ? { accountId: agentAccountId, name: agentAccountId } : issue.assignee;
  const rec = agent ? await record(agent.accountId, workType) : null;
  if (rec && !rec.agentName) rec.agentName = agent.name;
  return { issue, workType, agent, rec };
}

// Peers on the same work type, for "who else could do this".
export async function peers(workType) {
  return (await allRecords()).filter((r) => r.workType === workType).map(({ signals, ...r }) => r);
}

// Find our own rovo:agent's Jira account. No API returns "my app's agent", so match by name
// among assignable agent accounts (ADR 0005).
export async function findTestAgent(client, projectKey) {
  const cached = await getMeta('testAgent');
  if (cached?.accountId) return cached;
  const tries = [
    route`/rest/api/3/user/assignable/search?project=${projectKey}&accountType=app&appType=agent&query=${TEST_AGENT_NAME}&maxResults=50`,
    route`/rest/api/3/user/assignable/search?project=${projectKey}&query=${TEST_AGENT_NAME}&maxResults=50`,
    route`/rest/api/3/user/search?query=${TEST_AGENT_NAME}&maxResults=50`,
  ];
  for (const path of tries) {
    try {
      const users = await jira(client, path);
      const hit = (users ?? []).find((u) => u.displayName === TEST_AGENT_NAME);
      if (hit) {
        const found = { accountId: hit.accountId, accountType: hit.accountType, appType: hit.appType };
        await setMeta('testAgent', found);
        return found;
      }
    } catch (e) {
      console.warn(`test agent lookup failed: ${e.message}`);
    }
  }
  return null;
}

// ---------- Jira events (trigger) ----------

const fieldOf = (i) => i.field ?? i.fieldId;

export async function onIssueEvent(event) {
  const issueId = event.issue?.id;
  if (!issueId) return;
  const items = event.changelog?.items ?? [];
  if (event.eventType === 'avi:jira:assigned:issue') await onAssigned(issueId);
  if (items.some((i) => fieldOf(i) === 'status')) await onStatus(issueId);
}

async function onAssigned(issueId) {
  const { issue, workType, agent, rec } = await issueRecord(asApp(), issueId);
  // Spike evidence (ADR 0005): keep what Jira says about the last assignee.
  const raw = await jira(asApp(), route`/rest/api/3/issue/${issueId}?fields=assignee`);
  const a = raw.fields?.assignee;
  console.log(`assigned ${issue.key} to ${a?.displayName} accountType=${a?.accountType} issueField.appType=${a?.appType} lookedUp.appType=${agent?.appType}`);
  await setMeta('lastAssignee', { issueKey: issue.key, name: a?.displayName ?? null, accountId: a?.accountId ?? null, accountType: a?.accountType ?? null, appType: agent?.appType ?? null, at: new Date().toISOString() });
  if (!agent?.isAgent) return;

  const isTestAgent = agent.name === TEST_AGENT_NAME;
  if (isTestAgent) await setMeta('testAgent', { accountId: agent.accountId, accountType: agent.accountType, appType: agent.appType });
  const d = decide(rec.level, 'complete', workType);
  await addComment(asApp(), issue.id, [
    [{ text: `Tenure: ${agent.name} is ${rec.level} on ${workType} work.` }],
    [summary(rec, workType)],
    [`Finishing this work item: ${d.decision.replace('_', ' ')}. ${d.reason}`],
    ...(blocksDone(rec.level, workType) ? [['The Tenure gate will block moving this work item to Done while it stays assigned to this agent.']] : []),
  ]);
  if (isTestAgent) await enqueue({ type: 'run', issueId: issue.id });
}

async function onStatus(issueId) {
  const issue = await getIssueWithAgent(asApp(), issueId);
  const done = await getDoneAt(issueId);
  const now = new Date().toISOString();
  if (issue.statusCategory === 'done' && !done && issue.assignee?.isAgent) {
    const workType = workTypeOf(issue);
    await setDoneAt(issueId, { at: now, agentId: issue.assignee.accountId, agentName: issue.assignee.name, workType });
    await addSignal({ agentId: issue.assignee.accountId, agentName: issue.assignee.name, workType, type: 'completed', issueKey: issue.key });
    return;
  }
  if (issue.statusCategory !== 'done' && done) {
    await setDoneAt(issueId, null);
    if (!isReopen({ fromCategory: 'done', toCategory: issue.statusCategory, doneAt: done.at, now })) return;
    await addSignal({ agentId: done.agentId, agentName: done.agentName, workType: done.workType, type: 'reopened', issueKey: issue.key, note: `Reopened to ${issue.status}` });
    const rec = await record(done.agentId, done.workType);
    await addComment(asApp(), issue.id, [
      [{ text: `Tenure recorded a reopen against ${done.agentName}.` }],
      [`Reopened within 14 days of Done. ${summary(rec, done.workType)}`],
    ]);
  }
}

// ---------- Test agent run (async consumer) ----------

async function transitionTo(issueId, category) {
  const { transitions = [] } = await jira(asApp(), route`/rest/api/3/issue/${issueId}/transitions`);
  const t = transitions.find((x) => x.to?.statusCategory?.key === category);
  if (!t) return null;
  await jira(asApp(), route`/rest/api/3/issue/${issueId}/transitions`, { body: { transition: { id: t.id } } });
  return t.to.name;
}

const RUN_SYSTEM = `You are Tenure Test Agent, a demo AI teammate. Given a Jira work item brief, write the plan you would follow.
Return only JSON: {"plan": "<two sentences>", "steps": ["<short step>", ...]} with at most 5 steps. Respect every constraint.`;

const validateRun = (o) => {
  const plan = String(o?.plan ?? '').trim().slice(0, 600);
  const steps = (Array.isArray(o?.steps) ? o.steps : []).map((s) => String(s).trim().slice(0, 200)).filter(Boolean).slice(0, 5);
  if (!plan) throw new Error('no plan');
  return { plan, steps };
};

export async function runTestAgent(issueId) {
  const { issue, workType, agent, rec } = await issueRecord(asApp(), issueId);
  if (agent?.name !== TEST_AGENT_NAME) return;
  const brief = missionBrief({ issue, text: adfText(issue.description), workType, records: (await allRecords()).filter((r) => r.workType === workType) });
  const d = decide(rec.level, 'complete', workType);
  const { value, source } = await llm({
    model: MODELS.default,
    system: RUN_SYSTEM,
    user: JSON.stringify({ goal: brief.goal, constraints: brief.constraints, pastFailures: brief.pastFailures }),
    validate: validateRun,
    fallback: () => ({ plan: `Work on "${issue.summary}" following the constraints in the description.`, steps: brief.constraints.slice(0, 3) }),
  });
  let moved = null;
  try {
    moved = await transitionTo(issue.id, 'indeterminate');
  } catch (e) {
    console.warn(`could not start ${issue.key}: ${e.message}`);
  }
  // Keep runs reported through report_run; only the test agent's own fields change.
  await setRun(issue.key, { ...((await getRun(issue.key)) ?? {}), by: TEST_AGENT_NAME, plan: value.plan, steps: value.steps, decision: d, source, at: new Date().toISOString() });
  const paras = [
    [{ text: `${TEST_AGENT_NAME} picked this up${moved ? ` and moved it to ${moved}` : ''}.` }],
    [`Plan: ${value.plan}`],
    ...value.steps.map((s, n) => [`${n + 1}. ${s}`]),
    [`check_autonomy (complete): ${d.decision}. ${d.reason}`],
  ];
  if (d.decision === 'allowed') {
    try {
      const to = await transitionTo(issue.id, 'done');
      paras.push([to ? `Work finished. Moved to ${to}.` : 'No transition to Done found from here.']);
    } catch (e) {
      paras.push([`Tried to finish, but Jira refused: ${e.message.slice(0, 300)}`]);
    }
  } else {
    paras.push(['Not finishing it myself. A person needs to review and close this work item.']);
  }
  await addComment(asApp(), issue.id, paras);
}

// ---------- Workflow validator (ADR 0002 layer 2) ----------

export async function validate({ issue, transition }) {
  try {
    const toId = transition?.to?.id;
    if (toId) {
      const status = await jira(asApp(), route`/rest/api/3/status/${toId}`);
      if (status?.statusCategory?.key !== 'done') return { result: true };
    }
    const { workType, agent, rec } = await issueRecord(asApp(), issue.key);
    if (!agent?.isAgent || !blocksDone(rec.level, workType)) return { result: true };
    return {
      result: false,
      errorMessage: `Tenure: ${agent.name} is on Probation for ${workType} work (${summary(rec, workType)}) Reassign this work item to a person to close it.`,
    };
  } catch (e) {
    // ponytail: fail open. A broken gate that blocks every Done is worse than one missed block.
    console.error(`validator error, allowing transition: ${e.message}`);
    return { result: true };
  }
}

// ---------- MCP tools (rovo:mcp + rovo:agent actions, ADR 0004) ----------

export async function getMissionBrief(client, issueKey) {
  const issue = await getIssueWithAgent(client, issueKey);
  const workType = workTypeOf(issue);
  return missionBrief({ issue, text: adfText(issue.description), workType, records: (await allRecords()).filter((r) => r.workType === workType) });
}

// Resolve an agent named by the caller to a ledger ID: our test agent, another Jira agent
// account with that display name, or a name-only ID for agents outside Jira.
// Returns null if the lookup failed, so the caller can fail closed (never a softer answer).
async function agentByName(client, issueKey, name) {
  if (name.toLowerCase() === TEST_AGENT_NAME.toLowerCase()) {
    const found = await findTestAgent(client, issueKey.split('-')[0]);
    if (found) return { accountId: found.accountId, name: TEST_AGENT_NAME };
  }
  try {
    const users = await jira(client, route`/rest/api/3/user/assignable/search?issueKey=${issueKey}&query=${name}&maxResults=20`);
    const hit = (users ?? []).find((u) => u.appType === 'agent' && u.displayName?.toLowerCase() === name.toLowerCase());
    if (hit) return { accountId: hit.accountId, name: hit.displayName };
  } catch (e) {
    console.warn(`agent lookup by name failed: ${e.message}`);
    return null;
  }
  // ponytail: name-only agents (e.g. Claude Code over MCP) get no signals yet, so they stay
  // Supervised with "not enough history" until PR outcomes are wired in (#21).
  return { accountId: nameId(name), name };
}

export async function checkAutonomy(client, { issueKey, action, agentAccountId, agentName }) {
  const issue = await getIssueWithAgent(client, issueKey);
  const workType = workTypeOf(issue);
  const pick = pickAgent({ agentAccountId, agentName, assignee: issue.assignee });
  if (!pick) {
    return {
      decision: 'require_review',
      reason: `${issue.key} is not assigned to an AI agent. Pass agentName (your name) so Tenure can check your record.`,
      workType,
      workItem: issue.key,
    };
  }
  const agent = pick.by === 'name' ? await agentByName(client, issue.key, pick.name) : pick;
  if (!agent) return { decision: 'require_review', reason: `Tenure could not look up agent "${pick.name}". Ask a human before you ${action}.`, workType, workItem: issue.key };
  const rec = await record(agent.accountId, workType);
  const name = rec.agentName ?? agent.name ?? agent.accountId;
  const d = decide(rec.level, action, workType);
  return { ...d, agent: name, level: rec.level, workType, record: summary(rec, workType), workItem: issue.key };
}

export async function reportRun(client, { issueKey, summary: text, prLink, testsRun }, accountId) {
  const issue = await getIssue(client, issueKey);
  const run = { summary: String(text ?? '').slice(0, 1000), prLink: prLink ? String(prLink).slice(0, 500) : null, testsRun: testsRun ? String(testsRun).slice(0, 500) : null, reportedBy: accountId ?? null, at: new Date().toISOString() };
  if (!run.summary.trim()) return { error: 'Give a one or two sentence summary of the run.' };
  const prev = (await getRun(issue.key)) ?? {};
  await setRun(issue.key, { ...prev, reported: [...(prev.reported ?? []), run].slice(-10) });
  const paras = [[{ text: 'Agent run reported to Tenure.' }], [run.summary]];
  if (run.prLink) paras.push(['PR: ', /^https:\/\//.test(run.prLink) ? { text: run.prLink, href: run.prLink } : run.prLink]);
  if (run.testsRun) paras.push([`Tests: ${run.testsRun}`]);
  await addComment(client, issue.id, paras);
  return { recorded: true, workItem: issue.key };
}
