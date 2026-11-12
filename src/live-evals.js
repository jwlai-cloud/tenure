// Live evals (shared runtime README, "Evals"): one golden scenario per request against the real
// model. Tools are fixtures, so nothing on the site changes. In its own handler so the eval
// scenarios are not bundled into the app's other functions. Needs the EVAL_TOKEN secret:
//   forge variables set -e development --encrypt EVAL_TOKEN <random>
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { runScenario } from '@codegeist/agent/evals.js';
import { makeTools } from './agent/tools.js';
import { reviewerConfig } from './agent/reviewer.js';
import { scenarios } from '../evals/scenarios.js';

// Fixtures replace every tool's run in evals, so the deps are never used.
// The model-call counter is shared with real reviews. A higher cap lets a full eval run finish,
// but it can use up the reviewer's daily 50 for the rest of that day. Run evals on the dev site only.
const evalConfig = { ...reviewerConfig(Object.values(makeTools({ jira: null, route: null, store: null }))), dailyCap: 200 };

export const liveEvals = async (req) => {
  const token = process.env.EVAL_TOKEN;
  const n = Number(req.queryParameters?.scenario?.[0]);
  const s = Number.isInteger(n) ? scenarios[n] : undefined;
  if (!token || req.headers?.['x-eval-token']?.[0] !== token || !s) return { outputKey: 'end' };
  const result = await runScenario(evalConfig, s, { chat, capKvs: kvs });
  const failures = [...result.failures, ...(s.verify?.(result) ?? [])];
  const pass = failures.length === 0;
  const { run } = result;
  console.log(JSON.stringify({ eval: result.name, pass, failures, status: run.status, modelCalls: run.modelCalls, costUsd: run.costUsd, calls: result.calls, answer: String(run.answer?.summary ?? '').slice(0, 2000), claims: (run.answer?.claims ?? []).map((c) => String(c.text).slice(0, 300)), dropped: (run.answer?.dropped ?? []).map((d) => `${String(d.text).slice(0, 200)} (${d.reason})`) }));
  try {
    await kvs.set(`evals:last:${n}`, { name: result.name, pass, failures, answer: run.answer, recording: result.recording });
  } catch (e) {
    console.log(JSON.stringify({ eval: result.name, recordingNotSaved: e.message }));
  }
  return { outputKey: pass ? 'pass' : 'fail' };
};
