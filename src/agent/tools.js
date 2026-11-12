// Tools for the Outcome Reviewer and mission brief agents (issue #22), in the shape of the
// shared agent runtime's tool contract (hub packages/shared/agent/README.md, shared ADR 0008).
// AI investigates and proposes; rules decide; people approve.
//
// makeTools(deps) keeps Forge imports out of this file, so the tools run under `node --test`.
// deps: { jira(client, path, options), route, store: { record, allRecords, addSignal, setLevelOverride } }
// PR, CI, review and revert tools are not here yet: they wait on the code host choice (#21).
import { WEIGHTS, LEVELS, workTypeOf, summary } from '../lib/score.js';

const BAD = Object.keys(WEIGHTS).filter((t) => WEIGHTS[t] < 0);
export const VERDICTS = ['agent_fault', 'scope_change', 'mistaken_reopen', 'gate_takeover', 'unrelated', 'could_not_attribute'];
const KEY = { type: 'string', pattern: '^[A-Z][A-Z0-9_]+-\\d+$', description: 'Jira work item key, e.g. TNR-3' };
// Tools read as the app, so keep them to the project the run is about: a model steered by
// text in a work item must not read another project's items for the person who started the run.
function inScope(key, ctx) {
  const project = String(ctx.input?.issueKey ?? ctx.input?.projectKey ?? '').split('-')[0];
  if (!project || String(key).split('-')[0] !== project) throw new Error(`${key} is outside this run's project${project ? ` (${project})` : ''}.`);
}
// Writes may only touch the agent, work type and work item the run is about. A model steered by
// work item text gets an error back instead of a proposal against someone else.
function sameTarget({ agentId, workType, workItem }, ctx) {
  const i = ctx.input ?? {};
  if (agentId !== i.agentId) throw new Error(`agentId must be this run's agent (${i.agentId}).`);
  if (workType !== i.workType) throw new Error(`workType must be this run's work type (${i.workType}).`);
  if (workItem !== undefined && workItem !== i.issueKey) throw new Error(`workItem must be this run's work item (${i.issueKey}).`);
}
const trim = (s, n) => (String(s ?? '').length > n ? `${String(s).slice(0, n)}…` : String(s ?? ''));

// ADF -> plain text.
function adfText(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  const inner = (node.content ?? []).map(adfText).join('');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? `${inner}\n` : inner;
}

export function makeTools({ jira, route, store }) {
  // The issue's assignee field has no appType; the assignable-user search does (ADR 0005).
  async function appTypeOf(ctx, key, user) {
    if (user.accountType !== 'app') return null;
    try {
      const users = await jira(ctx.asApp(), route`/rest/api/3/user/assignable/search?issueKey=${key}&accountId=${user.accountId}`);
      return users?.find((u) => u.accountId === user.accountId)?.appType ?? null;
    } catch {
      return null;
    }
  }

  const getWorkItem = {
    name: 'get_work_item',
    description: 'Read one Jira work item: summary, description, labels, work type, status, assignee and reporter.',
    effect: 'read',
    schema: {
      type: 'object',
      properties: { key: KEY, full: { type: 'boolean', description: 'Return the whole description instead of the first 3000 characters' } },
      required: ['key'],
      additionalProperties: false,
    },
    async run({ key, full = false }, ctx) {
      inScope(key, ctx);
      const i = await jira(ctx.asApp(), route`/rest/api/3/issue/${key}?fields=summary,description,labels,components,status,assignee,reporter`);
      const f = i.fields ?? {};
      const labels = f.labels ?? [];
      const components = (f.components ?? []).map((c) => c.name);
      return {
        cite: ctx.cite(i.key),
        key: i.key,
        summary: f.summary ?? '',
        description: trim(adfText(f.description), full ? 30_000 : 3000),
        labels,
        workType: workTypeOf({ labels, components }),
        status: f.status?.name ?? null,
        statusCategory: f.status?.statusCategory?.key ?? null,
        assignee: f.assignee ? { accountId: f.assignee.accountId, name: f.assignee.displayName, accountType: f.assignee.accountType, appType: await appTypeOf(ctx, i.key, f.assignee) } : null,
        reporter: f.reporter ? { accountId: f.reporter.accountId, name: f.reporter.displayName } : null,
      };
    },
  };

  const getWorkItemHistory = {
    name: 'get_work_item_history',
    description: 'Read the latest status and assignee changes of one Jira work item, oldest first: who changed what, and when. Use it to see who finished or reopened the work.',
    effect: 'read',
    schema: { type: 'object', properties: { key: KEY }, required: ['key'], additionalProperties: false },
    async run({ key }, ctx) {
      inScope(key, ctx);
      let page = await jira(ctx.asApp(), route`/rest/api/3/issue/${key}/changelog?maxResults=100`);
      // Pages come oldest first. The newest changes matter most, so read the last page.
      const earlier = page.isLast === false && page.total > 100;
      if (earlier) page = await jira(ctx.asApp(), route`/rest/api/3/issue/${key}/changelog?maxResults=100&startAt=${page.total - 100}`);
      const changes = (page.values ?? []).flatMap((h) =>
        (h.items ?? [])
          .filter((it) => ['status', 'assignee'].includes(it.field ?? it.fieldId))
          .map((it) => ({ at: h.created, by: h.author?.displayName ?? null, field: it.field ?? it.fieldId, from: it.fromString ?? null, to: it.toString ?? null })),
      );
      return { cite: ctx.cite(key), key, changes: changes.slice(-60), earlierChangesOmitted: earlier || changes.length > 60 };
    },
  };

  const getWorkItemComments = {
    name: 'get_work_item_comments',
    description: 'Read the latest comments on one Jira work item, newest first: who wrote what, and when. People often say here why they reopened or took over work.',
    effect: 'read',
    schema: { type: 'object', properties: { key: KEY }, required: ['key'], additionalProperties: false },
    async run({ key }, ctx) {
      inScope(key, ctx);
      const page = await jira(ctx.asApp(), route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=20`);
      const comments = (page.comments ?? []).map((c) => ({
        at: c.created,
        by: c.author?.displayName ?? null,
        byApp: c.author?.accountType === 'app', // Tenure's own comments and other bots
        text: trim(adfText(c.body).trim(), 800),
      }));
      return { cite: ctx.cite(key), key, comments };
    },
  };

  const getAgentRecord = {
    name: 'get_agent_record',
    description: "Read one agent's Tenure record for a work type: level, the level the numbers alone give, summary and the latest outcome signals.",
    effect: 'read',
    schema: {
      type: 'object',
      properties: { agentId: { type: 'string', description: 'Agent ledger ID: a Jira account ID, or name:<agent name>' }, workType: { type: 'string', description: 'Work type, e.g. migration' } },
      required: ['agentId', 'workType'],
      additionalProperties: false,
    },
    async run({ agentId, workType }, ctx) {
      const r = await store.record(agentId, workType);
      return {
        cite: ctx.cite(`record:${workType}`), // cite this when you state the agent's level or record
        agentId,
        agentName: r.agentName ?? null,
        workType,
        level: r.level,
        computedLevel: r.computedLevel,
        samples: r.samples,
        summary: summary(r, workType),
        signals: r.signals.slice(-10).map((s) => ({ ...(s.issueKey ? { cite: ctx.cite(s.issueKey) } : {}), type: s.type, workItem: s.issueKey ?? null, note: trim(s.note, 300), at: s.at })),
      };
    },
  };

  const listPastFailures = {
    name: 'list_past_failures',
    description: 'List recorded bad outcomes (reverted, reopened, sent back, broke the build) by any agent on one work type, newest first. Use it for mission briefs and to compare a new outcome with earlier ones.',
    effect: 'read',
    schema: { type: 'object', properties: { workType: { type: 'string', description: 'Work type, e.g. migration' } }, required: ['workType'], additionalProperties: false },
    async run({ workType }, ctx) {
      const failures = (await store.allRecords())
        .filter((r) => r.workType === workType)
        .flatMap((r) => r.signals.filter((s) => BAD.includes(s.type)).map((s) => ({ agentId: r.agentId, agent: r.agentName ?? r.agentId, ...s })))
        .sort((a, b) => String(b.at).localeCompare(String(a.at)))
        .slice(0, 15)
        .map((s) => ({ ...(s.issueKey ? { cite: ctx.cite(s.issueKey) } : {}), agentId: s.agentId, agent: s.agent, outcome: s.type, workItem: s.issueKey ?? null, note: trim(s.note, 300), at: s.at }));
      return { cite: ctx.cite(`failures:${workType}`), workType, failures };
    },
  };

  // The reviewer's classification, as a fixed value: evals check this, not the answer's wording.
  // Read-only: it changes nothing; the run's trace keeps it.
  const recordVerdict = {
    name: 'record_verdict',
    description: 'State your conclusion about the outcome, once, before your final answer. Changes nothing.',
    effect: 'read',
    schema: {
      type: 'object',
      properties: {
        cause: { type: 'string', enum: VERDICTS, description: "agent_fault: the agent's work was wrong or incomplete. scope_change: the goal changed after it finished. mistaken_reopen: reopened by mistake and closed again. gate_takeover: a person took over only to close it past Tenure's gate. unrelated: something outside the agent's work. could_not_attribute: the evidence does not show a cause." },
        reason: { type: 'string', maxLength: 400, description: 'One sentence on why' },
      },
      required: ['cause', 'reason'],
      additionalProperties: false,
    },
    async run({ cause, reason }, ctx) {
      return { cite: ctx.cite(`verdict:${cause}`), cause, reason: trim(reason, 400) };
    },
  };

  const recordOutcomeSignal = {
    name: 'record_outcome_signal',
    description: "Record one outcome signal against an agent's record, with the evidence for it. Only for outcomes you have verified with read tools. Changes the agent's score.",
    effect: 'write',
    schema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent ledger ID' },
        agentName: { type: 'string', description: 'Agent display name' },
        workType: { type: 'string', description: 'Work type, e.g. migration' },
        type: { type: 'string', enum: Object.keys(WEIGHTS), description: 'The outcome' },
        workItem: KEY,
        evidence: { type: 'string', maxLength: 600, description: 'What you saw that shows this outcome was the agent\'s doing. Name the items you read.' },
      },
      required: ['agentId', 'workType', 'type', 'workItem', 'evidence'],
      additionalProperties: false,
    },
    async run({ agentId, agentName, workType, type, workItem, evidence }, ctx) {
      sameTarget({ agentId, workType, workItem }, ctx);
      // The runtime keeps idempotencyKey stable across retries, so a retried step adds nothing.
      await store.addSignal({ agentId, agentName, workType, type, issueKey: workItem, note: trim(evidence, 300), evidence: trim(evidence, 600), id: ctx.idempotencyKey, source: 'agent', ...(ctx.approvedBy ? { approvedBy: ctx.approvedBy } : {}), ...(ctx.input?.eventAt ? { at: ctx.input.eventAt } : {}) }); // dated at the event, not the approval (ADR 0010)
      const r = await store.record(agentId, workType);
      return { cite: ctx.cite(workItem), recorded: true, readBack: summary(r, workType), level: r.level, samples: r.samples };
    },
  };

  const proposeLevelChange = {
    name: 'propose_level_change',
    description: "Propose a new level for an agent on one work type, with the reason. A lead must approve it; on approval the level applies until the next outcome observed in Jira.",
    effect: 'write',
    schema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'Agent ledger ID' },
        workType: { type: 'string', description: 'Work type, e.g. migration' },
        level: { type: 'string', enum: LEVELS },
        reason: { type: 'string', maxLength: 600, description: 'Why, citing the outcomes behind it' },
      },
      required: ['agentId', 'workType', 'level', 'reason'],
      additionalProperties: false,
    },
    async run({ agentId, workType, level, reason }, ctx) {
      sameTarget({ agentId, workType }, ctx);
      const before = await store.record(agentId, workType);
      // Citable, so the final answer can state the proposal (the runtime drops uncited claims).
      const cite = ctx.cite(`level:${workType}`);
      if (before.level === level) return { cite, changed: false, readBack: `Already ${level}.` };
      // This runs only after the runtime's approval gate; ctx.approvedBy is who approved it.
      const after = await store.setLevelOverride(agentId, workType, { level, reason: trim(reason, 600), by: ctx.approvedBy ?? `run:${ctx.runId}`, id: ctx.idempotencyKey });
      return { cite, changed: true, from: before.level, to: after.level, readBack: summary(after, workType) };
    },
  };

  return { getWorkItem, getWorkItemHistory, getWorkItemComments, getAgentRecord, listPastFailures, recordVerdict, recordOutcomeSignal, proposeLevelChange };
}
