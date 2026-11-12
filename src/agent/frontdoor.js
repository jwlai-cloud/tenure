// The Rovo and MCP front door (issue #22, shared ADR 0008): Rovo actions and rovo:mcp call the same
// tool definitions the Outcome Reviewer uses, as the calling user. Only `read` tools are exposed here;
// writes go through an agent run and its approval gate.
import { defineTools, checkArgs } from '@codegeist/agent';
import { missionBrief } from '../lib/brief.js';

export function makeFrontDoor(tools) {
  const byName = defineTools(Object.values(tools));

  // `client` is the calling user's Jira client (api.asUser() in an action), so Jira permissions
  // apply. Citations are plain IDs here: there is no run to ground against.
  async function call(name, args, client) {
    const tool = byName.get(name);
    if (!tool) throw new Error(`no tool ${name}`);
    if (tool.effect !== 'read') throw new Error(`${name} changes data and is not exposed directly`);
    const checked = checkArgs(tool, args);
    if (!checked.ok) throw Object.assign(new Error(checked.error), { badArgs: true });
    const ctx = { runId: 'frontdoor', callId: 'f', input: { issueKey: args.key }, idempotencyKey: null, approvedBy: null, asApp: () => client, cite: (id) => id, log() {} };
    return tool.run(checked.value, ctx);
  }

  // get_mission_brief, built from get_work_item and list_past_failures.
  async function brief(issueKey, client) {
    const item = await call('get_work_item', { key: issueKey, full: true }, client);
    // Tenure's records span projects, and Jira permissions don't cover them, so the user-facing
    // brief only shows past failures from this work item's project.
    const project = issueKey.split('-')[0];
    const failures = (await call('list_past_failures', { workType: item.workType }, client)).failures.filter((f) => String(f.workItem ?? '').split('-')[0] === project);
    return missionBrief({
      issue: {
        key: item.key,
        summary: item.summary,
        reporter: item.reporter,
        assignee: item.assignee ? { name: item.assignee.name, accountId: item.assignee.accountId, isAgent: item.assignee.appType === 'agent' } : null,
      },
      text: item.description,
      workType: item.workType,
      records: failures.map((f) => ({ agentName: f.agent, signals: [{ type: f.outcome, issueKey: f.workItem, note: f.note, at: f.at }] })),
    });
  }

  return { call, brief };
}
