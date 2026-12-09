// Live evals (shared runtime README, "Evals"): queue and poll behind a static web trigger. The trigger
// queues one golden scenario; a queue consumer (300 s) runs it against the real model and stores the
// result in KVS under evals:status:<n>. Tools are fixtures, so nothing on the site changes. In its own
// handler so the eval scenarios are not bundled into the app's other functions. Needs the EVAL_TOKEN
// secret: forge variables set -e development --encrypt EVAL_TOKEN <random>
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import { liveEvalHandlers } from '@codegeist/agent/evals.js';
import { dailyCap } from './lib/fallback.js';
import { makeTools } from './agent/tools.js';
import { reviewerConfig } from './agent/reviewer.js';
import { scenarios, checks } from '../evals/scenarios.js';

// Fixtures replace every tool's run in evals, so the deps are never used.
// The model-call counter is shared with real reviews. A higher cap lets a full eval run finish,
// but it can use up the reviewer's daily 50 for the rest of that day. Run evals on the dev site only.
const agentConfig = { ...reviewerConfig(Object.values(makeTools({ jira: null, route: null, store: null }))), dailyCap: dailyCap('200', 200) };

const evals = liveEvalHandlers({
  agentConfig,
  scenarios,
  chat,
  kvs,
  queue: new Queue({ key: 'live-evals' }),
  checks, // Tenure's own checks: verdict, writes, level
});

export const liveEvals = (req) => evals.trigger(req); // ?scenario=n&start=<nonce> queues; ?scenario=n polls
export const liveEvalsRun = (event) => evals.consumer(event);
