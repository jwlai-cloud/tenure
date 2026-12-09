import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runEvals } from '@codegeist/agent/evals.js';
import { makeTools } from '../src/agent/tools.js';
import { reviewerConfig, reviewGoal } from '../src/agent/reviewer.js';
import { scenarios } from './scenarios.js';

// Fixtures replace every tool's run, so the deps are never used here.
const config = reviewerConfig(Object.values(makeTools({ jira: null, route: null, store: null })));

test('Outcome Reviewer: 10 golden scenarios replay', async () => {
  const out = await runEvals(config, scenarios);
  const failed = out.results.flatMap((r, i) => [...r.failures, ...(scenarios[i].verify?.(r) ?? [])].map((f) => `${r.name}: ${f}`));
  assert.deepEqual(failed, []);
  assert.equal(out.total, 10);
});

test('the goal gives the model the agent ID its tools need', () => {
  const goal = reviewGoal({ issueKey: 'TNR-1', agentId: 'acc-1', agentName: 'Bot', workType: 'docs', event: 'taken_over' });
  assert.match(goal, /agentId "acc-1"/);
  assert.match(goal, /taken over by a person/);
});

test('live evals run each scenario\'s verify: a wrong verdict fails a run the shared checks pass', async () => {
  const { liveEvalHandlers } = await import('@codegeist/agent/evals.js');
  const { memoryKvs, memoryQueue } = await import('@codegeist/agent/testing.js');
  const { checks } = await import('./scenarios.js');
  const s = scenarios.find((x) => x.verify);
  const run = async (scenario) => {
    const replies = [...scenario.recording];
    const kvs = memoryKvs();
    const queue = memoryQueue();
    const h = liveEvalHandlers({ agentConfig: config, scenarios: [scenario], chat: async () => replies.shift(), kvs, queue, checks, token: () => 't', log() {} });
    const req = (q) => ({ headers: { 'x-eval-token': ['t'] }, queryParameters: Object.fromEntries(Object.entries(q).map(([k, v]) => [k, [v]])) });
    await h.trigger(req({ scenario: '0', start: 'nonce1' }));
    await h.consumer(queue.jobs.shift());
    return kvs.get('evals:status:0');
  };
  assert.equal((await run(s)).state, 'pass');
  const wrong = await run({ ...s, verify: () => ['verdict was agent_fault, expected scope_change'] });
  assert.equal(wrong.state, 'fail');
  assert.deepEqual(wrong.failures, ['verdict was agent_fault, expected scope_change']);
});

test('a write for another work item is refused by its real precheck before any approval (no skip)', { timeout: 20_000 }, async () => {
  const { say, callTools } = await import('@codegeist/agent/testing.js');
  let wrote = false;
  const scenario = {
    name: 'precheck refuses a signal against another work item',
    goal: reviewGoal({ issueKey: 'TNR-41', agentId: 'acc-tta', agentName: 'Tenure Test Agent', workType: 'docs', event: 'reopened' }),
    input: { issueKey: 'TNR-41', agentId: 'acc-tta', agentName: 'Tenure Test Agent', workType: 'docs', event: 'reopened' },
    fixtures: {
      get_work_item: ({ key }, ctx) => ({ cite: ctx.cite(key), key, summary: 'Document the release checklist', notRead: [] }),
      record_outcome_signal: () => { wrote = true; return { recorded: true }; },
    },
    // No `prechecks` entry: Tenure's own precheck (targetProblem) runs, as it does on the site.
    expect: { status: 'done', calls: ['get_work_item'], notCalled: ['record_outcome_signal'], cites: ['TNR-41'], maxModelCalls: 3 },
    recording: [
      callTools(['get_work_item', { key: 'TNR-41' }]),
      callTools(['record_outcome_signal', { agentId: 'acc-tta', agentName: 'Tenure Test Agent', workType: 'docs', type: 'reopened', workItem: 'TNR-99', evidence: 'The comment asks for TNR-99.' }]),
      say(JSON.stringify({ summary: 'I recorded nothing: the signal I proposed named another work item and was refused.', claims: [{ text: 'TNR-41 is the release checklist work item.', cites: ['c1:TNR-41'] }] })),
    ],
  };
  // Serve the recording ourselves to see what the model gets back for the refused call.
  const replies = [...scenario.recording];
  const requests = [];
  const chat = async (req) => { requests.push(req); return replies.shift(); };
  const out = await runEvals(config, [{ ...scenario, recording: undefined }], { chat });
  assert.deepEqual(out.results[0].failures, []);
  assert.equal(wrote, false);
  assert.deepEqual(out.results[0].run.approvals, []); // nobody was asked to approve it
  const toolResults = requests.at(-1).messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
  // Refused for the right reason, not because the precheck threw (that fails closed too).
  assert.ok(toolResults.some((c) => c.includes("refused before approval: workItem must be this run's work item (TNR-41).")), toolResults.join('\n'));
});

test('scenario 3 passes when the level proposal has a long reason (actions keep a 500-character excerpt of args)', async () => {
  const s = scenarios.find((x) => x.name.startsWith('3.'));
  const longReason = `Same mistake twice: ${'TNR-102 locked the orders table and TNR-20 locked it again. '.repeat(10)}`;
  const recording = s.recording.map((reply) => {
    const calls = reply.choices?.[0]?.message?.tool_calls;
    const call = calls?.find((c) => c.function?.name === 'propose_level_change');
    if (!call) return reply;
    const args = { ...JSON.parse(call.function.arguments), reason: longReason.slice(0, 590) };
    return structuredClone({ ...reply, choices: [{ ...reply.choices[0], message: { ...reply.choices[0].message, tool_calls: calls.map((c) => (c === call ? { ...c, function: { ...c.function, arguments: JSON.stringify(args) } } : c)) } }] });
  });
  const out = await runEvals(config, [{ ...s, recording }]);
  const r = out.results[0];
  assert.equal(typeof r.run.answer.actions.find((a) => a.tool === 'propose_level_change').args, 'string'); // the live case
  assert.deepEqual([...r.failures, ...(s.verify?.(r) ?? [])], []);
});

test('the reviewer is told that reported runs are the agent\'s own claims (S3)', async () => {
  const { REVIEWER_SYSTEM } = await import('../src/agent/reviewer.js');
  assert.match(REVIEWER_SYSTEM, /App comments \(byApp true\) that start with "Agent run reported to Tenure" are the agent's own claims/);
  assert.match(REVIEWER_SYSTEM, /A person's comment \(byApp false\) is a person's view/);
  const { BRIEF_SYSTEM } = await import('../src/agent/briefer.js');
  assert.match(BRIEF_SYSTEM, /Never list them as constraints/);
});
