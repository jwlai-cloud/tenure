// "Load demo data" (shared ADR 0003). Four short steps, each well under the 25 s resolver limit.
// Safe to run twice: the seeded history is replaced, work items are added again.
import { asUser, route, jira } from './atlassian.js';
import { addSignal, clearAgent, getMeta, setMeta } from './store.js';
import { planDemoProject, pickIssueType, CANDIDATES, demoAgentIdentity, AGENT_SURFACE_HINT } from './lib/demokey.js';
import { nameId } from './lib/agent.js';
import { findTestAgent, TEST_AGENT_NAME } from './tenure.js';
import { addGate } from './lib/gate.js';

// TENURE_DEMO_KEY (a Forge variable) lets a dev check run Load demo data on a fresh project (#11).
const override = String(process.env.TENURE_DEMO_KEY ?? '').trim().toUpperCase();
export const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/.test(override) ? override : 'TNR';

const daysAgo = (d) => new Date(Date.now() - d * 86400_000).toISOString();
const NOTE = 'Demo history';

// Past outcomes. The test agent gets one Probation record (migration) and one Trusted record (docs).
const history = (testAgentId, PROJECT_KEY) => [
  ...[
    ['completed', `${PROJECT_KEY}-101`],
    ['reverted', `${PROJECT_KEY}-102`, 'Migration locked the orders table for 9 minutes; reverted.'],
    ['completed', `${PROJECT_KEY}-103`],
    ['reverted', `${PROJECT_KEY}-104`, 'Dropped a column still read by billing; reverted.'],
    ['completed', `${PROJECT_KEY}-105`],
  ].map(([type, issueKey, note], i) => ({ agentId: testAgentId, agentName: TEST_AGENT_NAME, workType: 'migration', type, issueKey, note: note ?? NOTE, at: daysAgo(40 - i * 5) })),
  ...Array.from({ length: 6 }, (_, i) => ({ agentId: testAgentId, agentName: TEST_AGENT_NAME, workType: 'docs', type: 'completed', issueKey: `${PROJECT_KEY}-${110 + i}`, note: NOTE, at: daysAgo(45 - i * 4) })),
  ...['merged_clean', 'merged_clean', 'merged_clean', 'merged_clean', 'merged_clean'].map((type, i) => ({ agentId: 'demo:cursor', agentName: 'Cursor (demo)', workType: 'migration', type, issueKey: `${PROJECT_KEY}-${120 + i}`, note: NOTE, at: daysAgo(35 - i * 6) })),
  ...['merged_clean', 'changes_requested', 'merged_clean', 'merged_clean'].map((type, i) => ({ agentId: 'demo:copilot', agentName: 'Copilot (demo)', workType: 'tests', type, issueKey: `${PROJECT_KEY}-${130 + i}`, note: NOTE, at: daysAgo(20 - i * 4) })),
];

const adf = (...paragraphs) => ({ type: 'doc', version: 1, content: paragraphs.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });

const ISSUES = [
  {
    summary: 'Add an index on orders.customer_id',
    labels: ['migration'],
    description: adf('Order lookups by customer are slow at peak. Add an index on orders.customer_id.', 'Must run online with no table lock. Never drop or rename columns.', 'Demo data created by Tenure.'),
  },
  {
    summary: 'Update the README setup steps for Node 22',
    labels: ['docs'],
    description: adf('The setup steps still say Node 18. Update them for Node 22 and the new env file.', 'Keep the steps short.', 'Demo data created by Tenure.'),
  },
  {
    summary: 'Add tests for refund rounding',
    labels: ['tests'],
    description: adf('Refunds of odd cent amounts round the wrong way. Add tests that cover half-cent cases.', 'Do not change production code.', 'Demo data created by Tenure.'),
  },
];

// Step 1: the demo project. Reuses Tenure's own demo project (the stored key first), never someone
// else's, and otherwise creates one on the first key and name Jira accepts (#12).
export async function demoProject({ accountId }) {
  const user = asUser();
  const stored = await getMeta('demoProjectKey');
  const candidates = [...new Set([stored, PROJECT_KEY, ...CANDIDATES].filter(Boolean))];
  const existing = {};
  for (const key of candidates) {
    existing[key] = await jira(user, route`/rest/api/3/project/${key}`).catch((e) => {
      if (e.status === 404) return null; // no such project, or one this user can't see: create will tell
      throw e;
    });
  }
  const plan = planDemoProject(candidates, existing);
  if (plan.reuse) {
    await setMeta('demoProjectKey', plan.reuse);
    return { projectKey: plan.reuse, created: false, name: existing[plan.reuse].name };
  }
  const refusals = [];
  for (const { key, names } of plan.create) {
    for (const name of names) {
      try {
        await jira(user, route`/rest/api/3/project`, {
          body: { key, name, projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic', leadAccountId: accountId },
        });
        await setMeta('demoProjectKey', key);
        return { projectKey: key, created: true, name };
      } catch (e) {
        if (e.status !== 400) throw e; // 400: key or name already taken; try the next
        refusals.push(`${key}: ${e.message.slice(0, 200)}`);
        console.log(`demo project ${key} "${name}" refused: ${e.message.slice(0, 200)}`);
      }
    }
  }
  if (!plan.create.length) throw new Error(`Could not create the demo project: keys ${candidates.join(', ')} are all in use. Rename or delete one of them, then load demo data again.`);
  // Name the real reasons: on a site without Jira Software, say, a key is free but the create fails.
  throw new Error(`Could not create the demo project. Jira said: ${[...new Set(refusals)].slice(-3).join(' | ')}`);
}

// The demo project's key, as chosen by step 1 (TNR until then).
export const demoKey = async () => (await getMeta('demoProjectKey')) ?? PROJECT_KEY;

// Step 2: the history. Needs the test agent's Jira account, which exists once Rovo has the agent.
export async function demoHistory() {
  const key = await demoKey();
  const agent = demoAgentIdentity(await findTestAgent(asUser(), key), TEST_AGENT_NAME, nameId);
  // Clear both identities, so switching between them (the account appears later) leaves no stale record.
  for (const id of new Set([agent.accountId, nameId(TEST_AGENT_NAME), 'demo:cursor', 'demo:copilot'])) await clearAgent(id);
  for (const s of history(agent.accountId, key)) await addSignal(s);
  return { agent, nameOnly: agent.nameOnly, signals: history(agent.accountId, key).length, ...(agent.nameOnly ? { hint: AGENT_SURFACE_HINT } : {}) };
}

// Step 3: work items for the judge to assign to the test agent.
export async function demoIssues() {
  const key = await demoKey();
  const project = await jira(asUser(), route`/rest/api/3/project/${key}?expand=issueTypes`);
  const type = pickIssueType(project.issueTypes);
  if (!type) throw new Error(`Project ${key} has no work type Tenure can use for the demo work items.`);
  const out = [];
  for (const i of ISSUES) {
    const created = await jira(asUser(), route`/rest/api/3/issue`, {
      body: { fields: { project: { key }, issuetype: { id: type.id }, summary: i.summary, labels: i.labels, description: i.description } },
    });
    out.push({ key: created.key, summary: i.summary, workType: i.labels[0] });
  }
  return out;
}

// Step 4: add the Tenure gate to every transition into a Done status in the project's
// workflows (issue #2). Needs a Jira admin. Safe to run twice: skips transitions that have it.
// `gateKey` is the validator's extension ARI, e.g. ari:cloud:ecosystem::extension/<app>/<env>/static/tenure-gate.
export async function demoGate({ gateKey }) {
  const user = asUser();
  const key = await demoKey();
  const project = await jira(user, route`/rest/api/3/project/${key}`);
  const schemes = await jira(user, route`/rest/api/3/workflowscheme/project?projectId=${project.id}`);
  const scheme = schemes.values?.[0]?.workflowScheme;
  const names = [...new Set([scheme?.defaultWorkflow, ...Object.values(scheme?.issueTypeMappings ?? {})].filter(Boolean))];
  if (!names.length) throw new Error(`No workflow found for project ${key}.`);
  const found = await jira(user, route`/rest/api/3/workflows?expand=values.transitions`, { body: { workflowNames: names } });
  // Only touch workflows that this project alone uses: the gate must not land on other projects.
  const own = [];
  const skipped = [];
  for (const w of (found.workflows ?? []).filter((x) => names.includes(x.name))) {
    const usage = await jira(user, route`/rest/api/3/workflow/${w.id}/projectUsages`).catch(() => null);
    const ids = usage?.projects?.values?.map((p) => String(p.id));
    if (ids && ids.every((id) => id === String(project.id))) own.push(w);
    else skipped.push(w.name);
  }
  const { workflows, changed, doneTransitions } = addGate({ statuses: found.statuses, workflows: own }, gateKey);
  if (changed) {
    await jira(user, route`/rest/api/3/workflows/update`, {
      body: {
        statuses: found.statuses.map(({ id, name, statusCategory, statusReference, description }) => ({ id, name, statusCategory, statusReference, description })),
        workflows,
      },
    });
  }
  return { workflows: own.map((w) => w.name), skipped, added: changed, doneTransitions };
}
