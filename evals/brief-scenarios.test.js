import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runEvals } from '@codegeist/agent/evals.js';
import { makeTools } from '../src/agent/tools.js';
import { briefConfig, BRIEF_TOOLS } from '../src/agent/briefer.js';
import { briefScenarios } from './brief-scenarios.js';

const config = briefConfig(Object.values(makeTools({ jira: null, route: null, store: null })));

test('mission brief: golden scenarios replay', async () => {
  const out = await runEvals(config, briefScenarios);
  const failed = out.results.flatMap((r, i) => [...r.failures, ...(briefScenarios[i].verify?.(r) ?? [])].map((f) => `${r.name}: ${f}`));
  assert.deepEqual(failed, []);
});

test('the brief agent has only read tools', () => {
  assert.deepEqual(config.tools.map((t) => t.name).sort(), [...BRIEF_TOOLS].sort());
  assert.ok(config.tools.every((t) => t.effect === 'read'));
});

test('B1 fails if the brief cites no page', async () => {
  const s = briefScenarios[0];
  const bad = { ...s, recording: [...s.recording.slice(0, -1), s.recording.at(-1)].map((r, i, a) => (i === a.length - 1 ? JSON.parse(JSON.stringify(r).replace('c3:page:42', 'c1:TNR-8')) : r)) };
  const r = (await runEvals(config, [bad])).results[0];
  assert.ok(s.verify(r).length > 0);
});
