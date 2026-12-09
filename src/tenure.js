// Tenure's Jira-side operations: record lookups, signals from Jira events, the test agent run,
// the workflow gate and the three MCP tools. Everything here runs in the Jira installation,
// so it all shares one Forge storage (ADR 0006).
import { asApp, route, jira, getIssue, getUser, addComment } from './atlassian.js';
import { addSignal, record, allRecords, getDoneAt, setDoneAt, setRun, getRun, getMeta, setMeta } from './store.js';
import { workTypeOf, decide, blocksDone, summary, isReopen, UNREVIEWED_REOPEN } from './lib/score.js';
import { notRecorded } from './lib/fallback.js';
import { pastAssignees, riskyTypes } from './lib/gate.js';
import { cachedAppType, freshMiss, pickAgent, nameId, combineAnswers, creditFromReports, cleanName } from './lib/agent.js';
import { startReview, startBrief } from './agent/index.js';

export const TEST_AGENT_NAME = 'Tenure Test Agent';

// The issue's assignee field has accountType but no appType. Only the assignable-user
// search returns appType, so look it up there for app accounts (ADR 0005). Cached per account.
async function withAppType(client, issue) {
  const a = issue.assignee;
  if (!a || a.accountType !== 'app' || a.appType) return issue;
  const key = `appType:${a.accountId}`;
  let appType = await getMeta(key);
  if (freshMiss(appType)) appType = 'unknown';
  else if (!cachedAppType(appType)) {
    const users = await jira(client, route`/rest/api/3/user/assignable/search?issueKey=${issue.key}&accountId=${a.accountId}`);
    const found = users?.find((u) => u.accountId === a.accountId)?.appType;
    // Cache only a real answer: a miss (the account not assignable here yet, or a slow agent setup) must
    // not mark it "not an agent" forever (S8).
    await setMeta(key, cachedAppType(found) ? found : `miss@${Date.now()}`);
    appType = found ?? 'unknown';
  }
  issue.assignee = { ...a, appType, isAgent: appType === 'agent' };
  return issue;
}

export const getIssueWithAgent = async (client, idOrKey) => withAppType(client, await getIssue(client, idOrKey));

// -> { issue, workType, agent, rec } where agent/rec are null if no agent is assigned.
export async function issueRecord(client, idOrKey) {
  const issue = await getIssueWithAgent(client, idOrKey);
  const workType = workTypeOf(issue);
  const agent = issue.assignee;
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
  const statusChanged = items.some((i) => fieldOf(i) === 'status');
  if (event.eventType === 'avi:jira:assigned:issue') {
    await onAssigned(issueId);
    // "Reopen and assign to me" in one edit is one cause: review it once, as a reopen.
    if (!statusChanged) await onTakenOver(issueId, items.find((i) => fieldOf(i) === 'assignee'), event.changelog?.id);
    await onAgentAssigned(issueId, event.changelog?.id);
  }
  if (statusChanged) await onStatus(issueId);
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
  const paras = [
    [{ text: `Tenure: ${agent.name} is ${rec.level} on ${workType} work.` }],
    [summary(rec, workType)],
    [`Finishing this work item: ${d.decision.replace('_', ' ')}. ${d.reason}`],
    ...(blocksDone(rec.level, workType) ? [['The Tenure gate will block moving this work item to Done while it stays assigned to this agent.']] : []),
  ];
  // The test agent does no real work: Tenure simulates its run by the rule, finishing the work item when
  // allowed, otherwise leaving it for a person (ADR 0007). The comment says so ("simulated run").
  if (isTestAgent) paras.push([await finishTestAgentWork(issue, d)]);
  await addComment(asApp(), issue.id, paras);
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
  // Not an agent assignee: credit the outside agent that reported a run on it over MCP, if any. Its done
  // record names that agent, so a reopen within 14 days is reviewed against it like any other.
  if (issue.statusCategory === 'done' && !done) {
    const runs = (await getRun(issue.key)) ?? {};
    const found = creditFromReports(runs.reported, Date.now(), TEST_AGENT_NAME);
    if (found) {
      const { index, ...credit } = found;
      const workType = workTypeOf(issue);
      // Mark the report first: it credits this Done only, so Done/reopen cycles don't each start a review.
      await setRun(issue.key, { ...runs, reported: runs.reported.map((r, i) => (i === index ? { ...r, credited: now } : r)) });
      await setDoneAt(issueId, { at: now, ...credit, workType });
      await addSignal({ ...credit, workType, type: 'completed', issueKey: issue.key, note: 'From a reported run (report_run)' });
    }
    return;
  }
  if (issue.statusCategory !== 'done' && done) {
    await setDoneAt(issueId, null);
    if (!isReopen({ fromCategory: 'done', toCategory: issue.statusCategory, doneAt: done.at, now })) return;
    // The Outcome Reviewer decides whether the reopen was the agent's doing (ADR 0009).
    // If a run cannot start, nothing is recorded: a penalty needs a review a person approves (S5).
    // One review per reopen: `done.at` identifies it, so a second delivery of the event starts nothing.
    let started;
    try {
      started = await startReview({ issueKey: issue.key, agentId: done.agentId, agentName: done.agentName, workType: done.workType, event: 'reopened', eventAt: now }, `reopened:${done.at}`);
    } catch (e) {
      console.warn(`review could not start for ${issue.key}, recording nothing: ${e.message}`);
      await addComment(asApp(), issue.id, [[notRecorded('reopened', 'the review could not start')]]).catch((err) => console.warn(`comment failed: ${err.message}`));
      await addSignal({ agentId: done.agentId, agentName: done.agentName, workType: done.workType, type: UNREVIEWED_REOPEN, issueKey: issue.key, note: 'Reopened; not reviewed', at: now });
      return;
    }
    if (!started) return; // duplicate delivery
    try {
      await addComment(asApp(), issue.id, [
        [{ text: `Tenure is reviewing this reopen of ${done.agentName}'s work.` }],
        ['The Outcome Reviewer reads the history, decides whether it was the agent\'s doing, and proposes what to record. A project admin or Jira admin approves it in the Tenure panel on this work item.'],
      ]);
    } catch (e) {
      console.warn(`could not comment on ${issue.key}: ${e.message}`); // the review runs anyway
    }
  }
}

// A work item was assigned to an AI agent: prepare its mission brief (#23).
async function onAgentAssigned(issueId, changelogId) {
  try {
    const issue = await getIssueWithAgent(asApp(), issueId);
    if (!issue.assignee?.isAgent) return;
    await startBrief({ issueKey: issue.key, agentId: issue.assignee.accountId, agentName: issue.assignee.name }, changelogId ?? `${issue.assignee.accountId}:${new Date().toISOString().slice(0, 13)}`);
  } catch (e) {
    console.warn(`mission brief could not start for ${issueId}: ${e.message}`); // the rule-built brief still works
  }
}

// A person took a work item over from an agent Tenure knows: start a review (ADR 0009).
// `item` is the assignee entry of the event's changelog; its from/to are account IDs.
// Uses the event's `to`, not the current assignee, which may have changed again since.
async function onTakenOver(issueId, item, changelogId) {
  const fromId = item?.from;
  const toId = item?.to;
  if (!fromId || !toId || (await getMeta(`appType:${fromId}`)) !== 'agent') return; // unassign: no take-over
  try {
    const to = await getUser(asApp(), toId);
    if (to.accountType !== 'atlassian') return; // agent to agent, or to an app
    const issue = await getIssue(asApp(), issueId);
    const agentName = (await getUser(asApp(), fromId)).name ?? fromId;
    await startReview({ issueKey: issue.key, agentId: fromId, agentName, workType: workTypeOf(issue), event: 'taken_over', eventAt: new Date().toISOString() }, `taken_over:${changelogId ?? `${fromId}>${toId}`}`);
  } catch (e) {
    console.warn(`take-over review could not start for work item ${issueId}: ${e.message}`); // no rule fallback: a take-over alone proves nothing
  }
}

// ---------- Test agent: act on the rule ----------

async function transitionTo(issueId, category) {
  const { transitions = [] } = await jira(asApp(), route`/rest/api/3/issue/${issueId}/transitions`);
  const t = transitions.find((x) => x.to?.statusCategory?.key === category);
  if (!t) return null;
  await jira(asApp(), route`/rest/api/3/issue/${issueId}/transitions`, { body: { transition: { id: t.id } } });
  return t.to.name;
}

// -> one sentence for the assignment comment. Also stored for the record card.
async function finishTestAgentWork(issue, d) {
  let outcome;
  try {
    if (d.decision === 'allowed') {
      const to = await transitionTo(issue.id, 'done');
      outcome = to ? `${TEST_AGENT_NAME} finished it and moved it to ${to} (simulated run).` : `${TEST_AGENT_NAME} found no transition to Done from here (simulated run).`;
    } else if (issue.statusCategory === 'done') {
      // Never move a finished item back: our own move would read as a reopen against the agent.
      outcome = `${TEST_AGENT_NAME} left it as it is (already ${issue.status}; simulated run).`;
    } else {
      const to = await transitionTo(issue.id, 'indeterminate');
      outcome = `${TEST_AGENT_NAME} ${to ? `moved it to ${to} and ` : ''}left it for a person to review and close (simulated run).`;
    }
  } catch (e) {
    outcome = `${TEST_AGENT_NAME} tried to move it, but Jira refused: ${e.message.slice(0, 300)}`;
  }
  // Keep runs reported through report_run; only the test agent's own fields change.
  try {
    await setRun(issue.key, { ...((await getRun(issue.key)) ?? {}), by: TEST_AGENT_NAME, decision: d, outcome, at: new Date().toISOString() });
  } catch (e) {
    console.warn(`could not store the run for ${issue.key}: ${e.message}`); // the comment still posts
  }
  return outcome;
}

// ---------- Workflow validator (ADR 0002 layer 2) ----------

export async function validate({ issue, transition }) {
  try {
    const toId = transition?.to?.id;
    if (toId) {
      const status = await jira(asApp(), route`/rest/api/3/status/${toId}`);
      if (status?.statusCategory?.key !== 'done') return { result: true };
    }
    const { issue: full, workType, agent, rec } = await issueRecord(asApp(), issue.key);
    if (agent?.isAgent && blocksDone(rec.level, workType)) {
      return {
        result: false,
        errorMessage: `Tenure: ${agent.name} is on Probation for ${workType} work (${summary(rec, workType)}) Reassign this work item to a person to close it.`,
      };
    }
    // Not with a person: check every agent it has been with, for every risky type it has or had, so
    // unassigning, passing it to another agent, or removing a risky label can't open the gate.
    const toPerson = full.assignee && full.assignee.accountType === 'atlassian' && !full.assignee.isAgent;
    if (toPerson) return { result: true };
    const history = await allChangelog(full.key);
    if (!history.complete) {
      return { result: false, errorMessage: 'Tenure: this work item has too long a history to check. Assign it to a person to close it.' };
    }
    const ids = [...new Set([full.assignee?.accountId, ...pastAssignees(history.values)].filter(Boolean))];
    for (const type of riskyTypes(full, history.values)) {
      for (const id of ids) {
        const prev = await record(id, type);
        if (blocksDone(prev.level, type)) {
          const name = prev.agentName ?? 'an earlier agent';
          return {
            result: false,
            errorMessage: `Tenure: this work item has been with ${name}, who is on Probation for ${type} work (${summary(prev, type)}) Assign it to a person to close it.`,
          };
        }
      }
    }
    return { result: true };
  } catch (e) {
    // ponytail: fail open. A broken gate that blocks every Done is worse than one missed block.
    console.error(`validator error, allowing transition: ${e.message}`);
    return { result: true };
  }
}

// The whole changelog of an issue, up to 10 pages (1000 changes): { values, complete }. The gate blocks
// when it is incomplete, so padding the history can't open it.
async function allChangelog(key) {
  const values = [];
  for (let startAt = 0, i = 0; i < 10; i++) {
    const page = await jira(asApp(), route`/rest/api/3/issue/${key}/changelog?maxResults=100&startAt=${startAt}`);
    const got = page.values ?? [];
    values.push(...got);
    startAt += got.length;
    const done = !got.length || (Number.isFinite(page.total) ? startAt >= page.total : page.isLast !== false);
    if (done) return { values, complete: true };
  }
  return { values, complete: false };
}

// ---------- MCP tools (rovo:mcp + rovo:agent actions, ADR 0004) ----------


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

export async function checkAutonomy(client, { issueKey, action, agentName }) {
  const issue = await getIssueWithAgent(client, issueKey);
  const workType = workTypeOf(issue);
  const pick = pickAgent({ agentName, assignee: issue.assignee });
  if (!pick) {
    return {
      decision: 'require_review',
      reason: `${issue.key} is not assigned to an AI agent. Pass agentName (your name) so Tenure can check your record.`,
      workType,
      workItem: issue.key,
    };
  }
  const agent = pick.by === 'name' ? await agentByName(client, issue.key, pick.name) : pick;
  const answer = async (a) => {
    const rec = await record(a.accountId, workType);
    return { ...decide(rec.level, action, workType), agent: rec.agentName ?? a.name ?? a.accountId, level: rec.level, workType, record: summary(rec, workType), workItem: issue.key };
  };
  const assigneeAgent = issue.assignee?.isAgent ? issue.assignee : null;
  const same = agent && assigneeAgent && agent.accountId === assigneeAgent.accountId;
  const own = agent ? await answer(agent) : null;
  const assignee = assigneeAgent && !same ? await answer({ accountId: assigneeAgent.accountId, name: assigneeAgent.name }) : null;
  return combineAnswers({
    own,
    assignee,
    // A name that resolved to a real Jira agent account (not a name-only MCP agent) that isn't the assignee.
    borrowed: agent && !same && !String(agent.accountId).startsWith('name:') ? agent.name : null,
    lookupFailed: agent ? null : `Tenure could not look up agent "${pick.name}". Ask a human before you ${action}.`,
  });
}

export async function reportRun(client, { issueKey, summary: text, prLink, testsRun, agentName }, accountId) {
  const issue = await getIssue(client, issueKey);
  // The comment is posted as the app, so check the caller may comment here themselves (S3).
  const perms = await jira(client, route`/rest/api/3/mypermissions?issueKey=${issue.key}&permissions=ADD_COMMENTS`);
  if (!perms?.permissions?.ADD_COMMENTS?.havePermission) return { error: `You can't comment on ${issue.key}, so Tenure can't record a run there for you.` };
  const run = { summary: String(text ?? '').slice(0, 1000), prLink: prLink ? String(prLink).slice(0, 500) : null, testsRun: testsRun ? String(testsRun).slice(0, 500) : null, reportedBy: accountId ?? null, agentName: cleanName(agentName) || null, at: new Date().toISOString() };
  if (!run.summary.trim()) return { error: 'Give a one or two sentence summary of the run.' };
  const prev = (await getRun(issue.key)) ?? {};
  await setRun(issue.key, { ...prev, reported: [...(prev.reported ?? []), run].slice(-10) });
  const by = accountId ? (await getUser(asApp(), accountId).catch(() => null))?.name : null;
  const paras = [[{ text: `Agent run reported to Tenure${run.agentName ? ` for ${run.agentName}` : ''}${by ? ` by ${by}` : ''}.` }], [run.summary]];
  if (run.prLink) paras.push(['PR: ', /^https:\/\//.test(run.prLink) ? { text: run.prLink, href: run.prLink } : run.prLink]);
  if (run.testsRun) paras.push([`Tests: ${run.testsRun}`]);
  // Posted as the app, not as the signed-in person: this is the agent's claim about its own work, and the
  // Outcome Reviewer must not read it as a person's comment (S3). Reading the work item above, as the
  // caller, still checks they can see it.
  await addComment(asApp(), issue.id, paras);
  return { recorded: true, workItem: issue.key };
}
