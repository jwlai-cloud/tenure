import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runEvals } from '@codegeist/agent/evals.js';
import { makeTools } from '../src/agent/tools.js';
import { reviewerConfig, reviewerPolicy } from '../src/agent/reviewer.js';
import { scenarios } from './scenarios.js';

// Fixtures replace every tool's run, so the deps are never used here.
const config = reviewerConfig(Object.values(makeTools({ jira: null, route: null, store: null })));

test('Outcome Reviewer: 10 golden scenarios replay', async () => {
  const out = await runEvals(config, scenarios);
  const failed = out.results.filter((r) => !r.pass).map((r) => `${r.name}: ${r.failures.join('; ')}`);
  assert.deepEqual(failed, []);
  assert.equal(out.total, 10);
});

test('no write is auto-allowed', () => {
  for (const tool of config.tools) assert.equal(reviewerPolicy({ tool, args: {}, run: { input: {} } }), false);
});
