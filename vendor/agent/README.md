# @codegeist/agent: shared agent runtime

Status: **built and checked on Forge (2026-11-12)**: hub issues #9 to #12. A real run paused for approval and resumed on the dev site.
Design: shared ADR 0008. Each app gets a copy in `vendor/agent`, the same way as `vendor/llm`
(the sync script is generalised in #9), and depends on it as `"@codegeist/agent": "file:vendor/agent"`.

AI investigates and proposes. Rules decide. People approve. Every step is logged.

This page is the contract. App sessions can define their tools against it now. From here on,
changes to the tool shape and `ctx` are additive only: new optional fields, nothing renamed or
removed. The runtime calls below may gain options.

## Define a tool

A tool is a plain object. Put each app's tools in `src/agent/tools.js`.

```js
import { route } from '@forge/api';

export const getIssue = {
  name: 'get_issue', // snake_case, unique in the app, at most 64 chars
  description: 'Read one Jira work item: key, summary, status and assignee name.',
  effect: 'read', // 'read' | 'write' | 'irreversible'
  schema: {
    type: 'object',
    properties: { key: { type: 'string', description: 'Work item key, e.g. DDGD-3' } },
    required: ['key'],
    additionalProperties: false,
  },
  async run({ key }, ctx) {
    const res = await ctx.asApp().requestJira(route`/rest/api/3/issue/${key}?fields=summary,status,assignee`);
    if (!res.ok) throw new Error(`get_issue ${key}: ${res.status}`);
    const { fields } = await res.json();
    return {
      cite: ctx.cite(key), // see "Citations"
      key,
      summary: fields.summary,
      status: fields.status.name,
      assignee: fields.assignee?.displayName ?? null,
    };
  },
};
```

| Field | Rule |
|---|---|
| `name` | `^[a-z][a-z0-9_]{0,63}$`. The model sees it. |
| `description` | What it returns and when to use it. The model picks tools from this, so say only what the tool really does. |
| `effect` | `read`: no side effects. `write`: changes data and can be undone (comment, reassign, create a page). `irreversible`: can't be undone (delete, resolve a JSM request, notify people). When unsure, pick the stronger class. The app's PR reviewer checks every `effect`. |
| `schema` | JSON Schema with `type: 'object'` at the top, or a zod object. Arguments are checked before `run`. For JSON Schema the runtime enforces `type`, `enum`, `const`, `properties`, `required`, `additionalProperties` (true or false), `items`, `pattern` (ECMAScript, unanchored: write `^…$`), `minLength`, `maxLength`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minItems` and `maxItems`; `title`, `description`, `default` and `examples` are ignored. Any other keyword fails at `createAgent`, so nothing the model sees goes unchecked. Type-specific keywords need a `type`; patterns with a nested quantifier (like `(a+)+`) are refused. Arguments named `__proto__`, `constructor` or `prototype` are rejected unless declared, strings over 100,000 characters are rejected, and `run` gets a JSON copy of the arguments. Use zod 4 for more. |
| `run(args, ctx)` | Async. Return JSON-serialisable data. Results over 8 KB are cut by the runtime, so trim long text yourself. Throw on failure: the message goes back to the model and the run continues. |
| `describe(args, ctx)` | Optional. One readable line for people, such as `Reassign DKD-3 to Ann Lee`, shown in the timeline and the approval prompt instead of the raw JSON. Runs server-side in `agent.view()`, so it can resolve names and titles: `ctx.asApp()`, `ctx.asUser()` (the viewer), `ctx.input`. Falls back to the JSON (and logs why) if it throws, takes over 3 s, or returns anything but a non-empty string. Text is kept on one line. Use `asUser()` for lookups whose text the viewer must be allowed to see. Keep it read-only. |

### Effect classes and the approval gate

- `read` tools always run.
- `write` tools pause the run in `awaiting_approval`, unless the app's `policy` returns `true` for that call.
- `irreversible` tools always pause. The policy is not asked.
- The policy is deterministic code, never the model. It gets the tool, the arguments and the run, including `run.input`, which is the run's scope:

```js
// Auto-allow comments on the work item the run is about. Every other write needs a person.
const policy = ({ tool, args, run }) => tool.name === 'add_comment' && args.key === run.input.issueKey;
```

- Default policy: no write runs without approval.
- **Precheck (optional, write and irreversible tools):** `precheck(args, ctx)` runs after the model proposes the
  call and before it is approved (or, for a write the policy allows, before it runs). Return a non-empty string
  (the reason) to refuse; anything else falsy, or `true`, goes ahead, so `cond && 'reason'` works. A throw, a
  timeout (15 s, `precheckTimeoutMs`) or an unexpected value also refuses: if the rule can't be checked, nobody
  is asked. A refusal goes back to the model as the tool result (`refused before approval: <reason>`), no
  approval is shown, and the timeline shows "Refused <tool>". Raw errors stay in the logs. The precheck gets
  copies of the arguments and input and can't cite. Keep it read-only (it may run more than once per call), and
  keep the same rule in `run()`: things change between the precheck and the approved write, and two calls in one
  turn are checked independently (two reassignments to an owner at 9 of 10 both pass).

```js
precheck: async ({ owner }, ctx) => ((await openItems(ctx, owner)) >= 10 ? `${owner} already owns 10 or more open items` : undefined),
```
- The runtime stores each tool call before running it, so `ctx.idempotencyKey` stays the same if a step is retried after a crash. Pass it to the API when it supports one. Otherwise check before you write (for example, look for a comment that carries the key).
- After a write, read the change back and return it (`{ commentId, readBack: '...' }`). The timeline shows it as "changed / read back".
- Writes made with `asApp()` show the app as the actor in Jira and Confluence. The run record keeps who approved each write.

**Rovo actions and `rovo:mcp`:** expose only `read` tools there directly. A `write` or `irreversible` tool on those surfaces must start a run (`agent.start`), so it goes through the gate.

### `ctx`

| Field | What it is |
|---|---|
| `ctx.runId` | ID of the run. |
| `ctx.callId` | ID of this tool call. Citation tokens from this call start with it. |
| `ctx.input` | The `input` the run was started with. |
| `ctx.asApp()` | `api.asApp()` from `@forge/api`: calls as the app. Use this by default. |
| `ctx.asUser()` | Calls as the person who started the run (`startedBy`), by offline impersonation: `api.asUser(accountId)`. Needed for Teamwork Graph, which has no `asApp()`. Throws if the run has no `startedBy`. `startedBy` must be `context.accountId` from a resolver, never an ID from a payload, a field or a tool argument: whoever it names is who the tool acts as. The app must declare the scopes it uses this way with `allowImpersonation: true` (see below). Use `asApp()` for everything else. |
| `ctx.cite(id)` | Registers `id` (a work item key, page ID, PR ID) as something the final answer may cite, and returns its citation token, `callId:id`. Put the token in your result next to the item. |
| `ctx.approvedBy` | Account ID of the person who approved this call, from the approval record. `null` for read tools and for writes the policy allowed. Store it in your own ledger. |
| `ctx.idempotencyKey` | `${runId}:${callId}`. Stable across retries. |
| `ctx.log(msg, data?)` | One structured log line tagged with run and call IDs. **No personal data** (Marketplace security requirement 6): log keys, IDs of runs and tools, counts and outcomes, never account IDs, names, or work item or page text. The runtime's own logs follow the same rule; details stay in the run record and the trace. |

### Calling as the user from a queued step

Steps run in a queue consumer, which has no user session: plain `api.asUser()` fails there with 401
`AUTH_TYPE_UNAVAILABLE`, and `api.asUser(accountId)` fails with 401 `NO_IMPERSONATION_SCOPES_DEFINED`
unless the manifest allows it. Declare scopes as a map, and mark only the ones a tool needs as the user:

```yaml
permissions:
  scopes:
    storage:app: {}
    write:jira-work: {}
    read:jira-work:
      allowImpersonation: true
    read:graph:user:atlassian:
      allowImpersonation: true
```

- Checked on the dev site (2026-11-12): with this, a queued `asUser(accountId).requestJira` returned 200 as that person, and `requestTeamworkGraph` got past sign-in.
- The app stayed eligible for Runs on Atlassian.
- Changing scopes is a major version: `forge deploy --approve MAJOR_VERSION_RULE`, then `forge install --upgrade`.
- Forge refuses to impersonate people without access to the app, and scopes that need the person's own consent (such as `read:me`).
- Keep the list short, and keep writes on `asApp()`: the approval record already says who approved. Shared ADR 0009 has the reasons.

### Citations

The final answer is a list of claims, each with the citation tokens that back it:

```js
run.answer = {
  summary: 'DDGD-3 conflicts with ADR-012.',
  claims: [{ text: 'DDGD-3 plans to store reviews in MongoDB.', cites: ['c2:DDGD-3'] }],
  dropped: [{ text: '...', reason: 'no valid citation' }],
  actions: [{ callId: 'c3', tool: 'add_comment', effect: 'write', args: { key: 'DDGD-3', body: '...' },
              decision: 'approved', by: '<accountId>', at: '...', ok: true, readBack: '...', cite: 'c3:decision' }],
};
```

- `actions` is written by the runtime from the run record, not by the model. It lists every `write` and
  `irreversible` call that ran or was rejected: `decision` is `approved`, `rejected` or `allowed by policy`,
  with who, when, the reason and the read-back. Show it next to the claims.
- A call a person approved or rejected returns a decision token (`c3:decision`) in its tool result, so the
  model can cite "the comment was rejected" and the claim survives grounding. For an approved call the token is
  citable only if the write then succeeded. `cite('decision')` is reserved.
- A `read` tool that ran and threw returns a failure token (`c2:failed`) with its error. A claim that cites it
  survives grounding, marked `failed: true` ("could not open X"); the timeline shows it as "Could not read". It
  proves only that the read failed, nothing about the item. Successful reads are unchanged, refused calls (bad
  arguments, unknown tool) and failed writes get no failure token, and `cite('failed')` is reserved.
- Limits: a claim that mixes a failure token with real tokens is dropped. A claim citing only failure tokens is
  kept with the model's own text, which grounding can't read, so `failed: true` is the signal: render those
  claims as "could not read", never as findings (`AgentTimeline` does). The free summary needs at least one
  claim backed by a real read. In evals, failure claims never satisfy `cites` or `answerIncludes`; use
  `failureIncludes: ['could not be opened']` to expect one.
- Ungrounded answers (stopped, cancelled, failed, cut) carry `actions` too: writes may have run before the stop.
- Long `args` in `actions` are cut to a 500-character string.

A claim is dropped unless every token it cites came from a tool result in this run (#12). So:

- Call `ctx.cite(id)` for every item a person might want to open, and return the token next to it.
- Cite real IDs (`DDGD-3`, page `123456`), not list positions.
- Don't cite things the tool didn't read.

## Register tools and start a run

```js
// src/agent/index.js
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import api from '@forge/api';
import { createAgent } from '@codegeist/agent';
import * as tools from './tools.js';

export const agent = createAgent({
  name: 'outcome-reviewer', // KVS key prefix and log tag
  chat, kvs, api,
  queue: new Queue({ key: 'agent-steps' }),
  tools: Object.values(tools),
  system: "You review the outcome of an AI agent's work item. ...",
  policy, // optional, see above
  canApprove: ({ run, call, action, accountId }) => isProjectAdmin(accountId, run.input.projectKey), // action: approve | reject | cancel (call is null for cancel)
  model: 'claude-sonnet-5', // or 'claude-opus-5' per agent
  budget: { maxSteps: 12, maxTokens: 300_000 }, // per run
  dailyCap: 200, // model calls per install per day, shared with every @codegeist/llm call
});
```

The runtime calls `chat` itself, not through `createLlm`: a tool loop can't use the JSON cache. It shares
the daily cap with the wrapper through `claimDailySlot` from `@codegeist/llm`, so the app needs both
packages vendored. Each model call claims a numbered KVS key with `keyPolicy: 'FAIL_IF_EXISTS'`, so
concurrent calls can't pass the cap.

Start a run from a resolver, trigger or schedule:

```js
const { runId } = await agent.start({
  goal: 'Review the outcome of DDGD-3 and propose a trust change if warranted.',
  input: { issueKey: 'DDGD-3' }, // stored with the run, given to tools and the policy
  startedBy: context.accountId, // from the Forge context, never from the client payload
});
```

`start` returns `{ runId, queued }`. If Forge's queue refuses the first push (it returned a bare `400` for
tens of seconds after a deploy), `start` retries after 2 and 5 s, which fits a resolver (25 s). A trigger
(55 s) can wait longer: `agent.start({ ..., pushRetryDelaysMs: [2000, 5000, 15000] })`. If every try fails,
`start` does **not** throw: the run stays `queued`, `queued` is `false`, and `sweep()` pushes it later, so a
run started by a webhook or trigger isn't lost. Show "waiting for the queue" when `queued` is false; the
sweep can take up to about 10.5 minutes (5.5 minutes stale plus the 5-minute trigger).

Every app must wire `sweep()` (below), once per agent name. Without it, a run whose push failed stays
queued forever. `sweep()` also re-pushes runs whose step job was lost, and runs waiting for approval that
already have a decision or cancel stored. A run it has pushed 3 times without progress fails with "step
keeps timing out".

Each step runs as one queue job. Wire the consumer once:

```yaml
# manifest.yml
modules:
  consumer:
    - key: agent-steps-consumer
      queue: agent-steps
      function: agent-step
  scheduledTrigger:
    - key: agent-sweep
      function: agent-sweep-run
      interval: fiveMinute
  function:
    - key: agent-step
      handler: index.agentStep
      timeoutSeconds: 300
    - key: agent-sweep-run
      handler: index.agentSweep
```

```js
// src/index.js
import { agent } from './agent/index.js';
export const agentStep = (event, context) => agent.step(event, context); // pass Forge's arguments as they are
export const agentSweep = () => agent.sweep(); // once per agent name; re-pushes runs stuck for over 5.5 minutes
```

Read and steer runs from resolvers. Always pass `accountId` from the Forge resolver context:

```js
await agent.get(runId); // { status, reason, goal, steps, pending, answer, usage, costUsd }
await agent.approve(runId, callId, { accountId }); // checks canApprove, records the decision, queues a step
await agent.reject(runId, callId, { accountId, reason: 'Wrong owner' }); // the model sees the reason
await agent.cancel(runId, { accountId }); // { status: 'cancelling' }; no further model or tool call runs
await agent.resume(runId); // re-queues a run whose queue job was lost; safe to repeat
await agent.list({ limit: 20 }); // newest first
await agent.trace(runId); // audit events, oldest first: started, model, tool, decision, finished
```

`get`, `list` and `trace` don't check who is asking. Check access in your resolver before you return
them. The trace keeps tool arguments, errors and read-backs (not raw results) for 90 days.

Show a run with the shared timeline (looked at, proposed, approved by, changed, read back):

```js
// resolver
import { timelineRows } from '@codegeist/agent';
resolver.define('run', async ({ payload }) => agent.view(payload.runId, { api })); // check access first; api: the resolver's, so asUser() is the viewer
```

```jsx
// UI Kit frontend
import { AgentTimeline } from '@codegeist/agent/timeline.jsx';
<AgentTimeline view={view} onApprove={(callId) => invoke('approve', { runId, callId })} onReject={(callId) => invoke('reject', { runId, callId })} />
```

`agent.view(runId, { api })` returns the same view as `timelineRows`, with each tool's `describe` applied (a
few at a time). `timelineRows` alone keeps the raw JSON. The approval prompt shows the described line and, below
it, the exact arguments, since that is what runs. Rows drop `args` once described; `pending` keeps them.

Approver rows carry the account ID in `row.by`, and `AgentTimeline` shows it with the UI Kit `User`
component, so people see names, not IDs. **Changed in #23:** the label is now just `Approved by` /
`Rejected by`; if you render rows yourself, render `row.by` with `<User accountId={row.by} />`.

- The first decision on a call wins. Each decision is its own KVS key, written once, so repeats and double clicks do nothing.
- Without `canApprove`, only the person who started the run (`startedBy`) may approve, reject or cancel. A run with no `startedBy` (a trigger or schedule) and write tools needs a `canApprove`, or `start` throws.
- A rejected call goes back to the model as a denied tool result, and the run continues.
- Every model call takes one daily-cap slot, including retries after a 429 or 5xx.
- Budgets: a run stops with a partial answer after `maxSteps` model calls, `maxTokens` tokens, at the daily cap, at 200 KB of history, or when an answer is cut at the output token limit. At most 8 tool calls per turn run; the rest go back to the model as errors.
- Status: `queued` → `running` → `awaiting_approval` → `running` → `done`, or `stopped` (budget or daily cap, with a partial answer), `failed` or `cancelled`. `stopped` and `failed` carry a `reason`.
- `costUsd` is an estimate. Until Sonnet 5 and Opus 5 prices are published, it uses Sonnet 4.5 ($3 in / $15 out per 1M tokens) and Opus 4.6 ($5 / $25) rates.

## Grounding

The runtime adds answer rules to your system prompt: the final reply is JSON with a `summary` and
`claims`, and every claim cites tokens from this run's tool results. `ground()` then keeps only claims
whose every token was returned by `ctx.cite()` in this run. The rest go to `answer.dropped` with a reason.
If every claim is dropped, the summary is replaced, so it can't carry them in. A reply that isn't JSON
becomes `{ summary, claims: [], dropped: [], grounded: false }`; so do stopped, cancelled and failed runs.

- A token is citable only if its tool call succeeded and the token is in the text the model received
  (results are cut at 8000 characters).
- The model's own summary is shown only when every claim it made was kept. Otherwise the shown summary is
  built from the kept claims.
- Limit: a valid token proves the agent read that item, not that the item supports the claim.
- The answer rules are added to every system prompt. Put app-specific output in tool calls (for example a
  `propose_*` write tool), not in extra fields of the final answer: `ground()` keeps only `summary` and `claims`.

## Testing your tools

`run` only touches the world through `ctx`, so tests pass a fake `ctx`:

```js
const ctx = { runId: 'r1', callId: 'c1', input: {}, cite: (id) => `c1:${id}`, asApp: () => fakeApi, log() {} };
assert.equal((await getIssue.run({ key: 'X-1' }, ctx)).key, 'X-1');
```

`@codegeist/agent/testing.js` has an in-memory KVS and queue, a scripted model (`scriptedChat`,
`say`, `callTools`) and `drain()` to run queued steps, for testing a whole agent.

## Evals

Each app keeps 10 to 20 golden scenarios. One scenario runs two ways:

- **Replay**, in `npm test`: the model's replies come from the scenario's `recording`. Fast and free.
- **Live**, against the real model inside Forge: prints a pass rate for the README.

Tools are replaced by the scenario's `fixtures` in both modes, so evals never touch a site. A write tool's `precheck` runs as is unless the scenario's `prechecks` stands in for it, in replay and live alike: a function (same rules as a real precheck), a reason string (refuses), or `'skip'`. Evals pass no site API, so a precheck that reads Jira or Confluence fails closed and refuses: give it a `prechecks` entry. A bad entry (a typo, `false`, an empty string) throws before any model call. Copy
`evals/sample.js` to start:

```js
export const scenarios = [{
  name: 'duplicate gets a comment',
  goal: 'Triage DEMO-7.',
  fixtures: { get_issue: ({ key }, ctx) => ({ cite: ctx.cite(key), key, summary: '...' }), add_comment: ({ body }) => ({ readBack: body }) },
  decisions: { add_comment: 'approve' }, // or 'reject'; default approve
  prechecks: { add_comment: ({ key }) => (key === 'DEMO-9' ? 'item is locked' : undefined) }, // or 'reason', or 'skip'
  expect: { status: 'done', calls: ['get_issue', 'add_comment'], notCalled: ['delete_issue'], cites: ['c1:DEMO-7'], answerIncludes: ['duplicate'], maxModelCalls: 6 },
  recording: [/* model replies, from a live run */],
}];
```

Replay test:

```js
import { runEvals } from '@codegeist/agent/evals.js';
test('golden scenarios', async () => assert.equal((await runEvals(agentConfig, scenarios)).rate, 1));
```

Live: a scenario can run longer than a web trigger may (HTTP 424), so live evals queue and poll. A
**static** web trigger (fixed outputs only, which keeps the Runs on Atlassian trust signal) queues the
scenario; a queue consumer runs it and stores the result; the script polls. `liveEvalHandlers` does both
sides and checks a secret, because evals spend real model calls:

```yaml
# manifest.yml
modules:
  webtrigger:
    - key: live-evals
      function: live-evals-trigger
      response:
        type: static
        outputs:
          - { key: queued, statusCode: 200, contentType: application/json, body: '{"queued":true}' }
          - { key: pending, statusCode: 200, contentType: application/json, body: '{"state":"pending"}' }
          - { key: pass, statusCode: 200, contentType: application/json, body: '{"state":"pass"}' }
          - { key: fail, statusCode: 200, contentType: application/json, body: '{"state":"fail"}' }
          - { key: notrun, statusCode: 200, contentType: application/json, body: '{"state":"notrun"}' }
          - { key: end, statusCode: 404, contentType: application/json, body: '{"end":true}' }
  consumer:
    - key: live-evals-consumer
      queue: live-evals
      function: live-evals-run
  function:
    - key: live-evals-trigger # keys must be unique across all modules, or forge lint fails
      handler: index.liveEvals
    - key: live-evals-run
      handler: index.liveEvalsRun
      timeoutSeconds: 300
```

```js
// src/index.js. Set the secret once: forge variables set --encrypt EVAL_TOKEN <random>
import { chat } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import { liveEvalHandlers } from '@codegeist/agent/evals.js';
const evals = liveEvalHandlers({
  agentConfig, scenarios, chat, kvs, queue: new Queue({ key: 'live-evals' }),
  // Optional: this app's own checks, run on every live result (#37). For example:
  //   checks: (s) => ({ failures: (r) => s.verify?.(r) ?? [] }),                                   // Tenure
  //   checks: (s) => ({ failures: (r) => extraFailures(s.expect, r.run, r.recording) }),           // DK, DDG
  //   checks: (s) => { const w = withWriteLog(s); return { scenario: w.scenario, failures: (r) => appChecks(s, r.run, w.writes, w.verdicts) }; }, // Provenance
});
export const liveEvals = (req) => evals.trigger(req); // ?scenario=n&start=<nonce> queues; ?scenario=n polls
export const liveEvalsRun = (event) => evals.consumer(event);
```

Then, from the hub, one app at a time: `EVAL_TOKEN=... scripts/live-evals.sh <web-trigger-url> [repeats]`.

- It runs scenario 0, 1, 2… until the trigger answers `end`. Each one is queued, then polled every 5 s.
- Forge allows 500k tokens a minute per site and model. The script waits 20 s between scenarios (`EVAL_PACE_S`).
- A scenario that hits that limit, doesn't finish within about 6.5 minutes, or gets an HTTP error (424, 429, 5xx) waits 60 s and is retried once. If it still can't run it counts as **not run**, not as a fail.
- Each start carries a nonce, so a late job from an earlier start, or a duplicate delivery, can't answer for the current one.
- It prints passed / run and not run, and exits non-zero unless everything ran and passed.
- Failure reasons are in `forge logs`, with one cost line per scenario that ran: `{"evalCost":n,"name","state","costUsd","tokensIn","tokensOut"}` (stale or redelivered jobs log none), so `forge logs | grep evalCost` sums the spend. Drop an app's own cost wrapper in the same change that syncs this, or every scenario is logged twice. A run that threw logs `costUsd: null` with `error: "run threw; cost unknown"`. A run that a newer start replaced mid-run still logs its line. Each scenario's result and `recording` are in KVS under `evals:status:<n>`, to copy into the replay scenario.
- A live run of 10 scenarios costs about $0.50 to $0.70 at the rates above: the apps measured $0.05 to $0.07 per scenario (the sample scenario alone is about $0.02). Live evals run once per app at sprint end.

A scenario fails if the status isn't `done` (unless `expect.status` says otherwise), the answer isn't
grounded (unless `expect.grounded: false`), recorded replies are left over in replay, or an expected call
didn't succeed. A `decisions` value other than `approve` or `reject` is an error. `expect.cites` takes item
IDs (`'DEMO-7'`), so the order of calls doesn't matter.
