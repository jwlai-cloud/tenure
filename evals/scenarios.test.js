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
