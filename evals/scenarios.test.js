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
