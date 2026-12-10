// Shared agent runtime (shared ADR 0008). Contract: README.md.
// No Forge imports: the app passes chat, kvs, queue and api, so this runs under plain `node --test`.
import { claimDailySlot, isTaken, parseJson } from '@codegeist/llm';

const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const EFFECTS = ['read', 'write', 'irreversible'];
const MAX_RESULT = 8000; // chars per tool result sent back to the model
const MAX_CALLS_PER_TURN = 8; // extra calls go back to the model as errors
const MAX_HISTORY_BYTES = 200_000; // KVS values max out at 240 KiB
const LEASE_MS = 330_000; // longer than the 300 s consumer timeout
const RETRIES = 3;
const TERMINAL = ['done', 'stopped', 'failed', 'cancelled'];
const TRACE_TTL = { value: 90, unit: 'DAYS' }; // model calls retried on 429 / 5xx

// ---------- tools ----------

export function defineTools(tools) {
  const byName = new Map();
  for (const t of tools) {
    if (!NAME.test(t?.name ?? '')) throw new Error(`bad tool name: ${t?.name}`);
    if (!EFFECTS.includes(t.effect)) throw new Error(`${t.name}: effect must be one of ${EFFECTS.join(', ')}`);
    if (typeof t.run !== 'function') throw new Error(`${t.name}: run must be a function`);
    if (t.precheck !== undefined && typeof t.precheck !== 'function') throw new Error(`${t.name}: precheck must be a function`);
    if (t.describe !== undefined && typeof t.describe !== 'function') throw new Error(`${t.name}: describe must be a function`);
    if (t.precheck && t.effect === 'read') throw new Error(`${t.name}: precheck is for write and irreversible tools`);
    if (byName.has(t.name)) throw new Error(`duplicate tool: ${t.name}`);
    // Real zod 4 schemas only (they carry `_zod`); anything else is compiled as JSON Schema.
    const zod = typeof t.schema?.safeParse === 'function' && typeof t.schema?._zod === 'object';
    if (typeof t.schema?.safeParse === 'function' && (!zod || typeof t.schema.toJSONSchema !== 'function')) throw new Error(`${t.name}: zod schemas need zod 4 (schema._zod, schema.toJSONSchema)`);
    const { $schema, ...parameters } = zod ? t.schema.toJSONSchema() : (t.schema ?? {});
    if (parameters.type !== 'object') throw new Error(`${t.name}: schema must be an object schema`);
    // A JSON Schema is compiled here, so a keyword the validator would ignore fails at startup (#26).
    // zod schemas validate themselves.
    const compiled = zod ? null : compile(parameters, `${t.name}: schema`);
    byName.set(t.name, { ...t, zod, parameters, compiled });
  }
  return byName;
}

const TYPES = {
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  integer: Number.isInteger,
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
};

// Every keyword the validator enforces, and annotations it may safely ignore. Anything else fails at registration.
export const SCHEMA_KEYWORDS = [
  'type', 'enum', 'const', 'properties', 'required', 'additionalProperties', 'items',
  'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minItems', 'maxItems',
];
const ANNOTATIONS = ['title', 'description', 'default', 'examples'];
const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype']; // rejected in arguments unless the schema declares them
const MAX_STRING = 100_000;

function compile(s, path) {
  const fail = (msg) => { throw new Error(`${path}: ${msg}`); };
  if (!TYPES.object(s)) fail('must be an object');
  for (const k of Object.keys(s)) if (!SCHEMA_KEYWORDS.includes(k) && !ANNOTATIONS.includes(k)) fail(`keyword "${k}" is not supported by the argument check; supported: ${SCHEMA_KEYWORDS.join(', ')}`);
  if (s.type === null || (Array.isArray(s.type) && !s.type.length)) fail('type must name at least one type');
  const types = [s.type ?? []].flat();
  for (const t of types) if (!Object.hasOwn(TYPES, t)) fail(`unknown type "${t}"`);
  // A keyword for one type is skipped for values of another, so it needs a type that pins the value.
  const needs = { properties: 'object', required: 'object', additionalProperties: 'object', items: 'array', minItems: 'array', maxItems: 'array', pattern: 'string', minLength: 'string', maxLength: 'string', minimum: 'number', maximum: 'number', exclusiveMinimum: 'number', exclusiveMaximum: 'number' };
  for (const [k, t] of Object.entries(needs)) {
    if (s[k] !== undefined && !types.some((x) => x === t || (t === 'number' && x === 'integer'))) fail(`${k} needs type "${t}"`);
  }
  const num = (k) => { if (s[k] !== undefined && !Number.isFinite(s[k])) fail(`${k} must be a number`); return s[k]; };
  const count = (k) => { if (s[k] !== undefined && !(Number.isInteger(s[k]) && s[k] >= 0)) fail(`${k} must be a non-negative integer`); return s[k]; };
  if (s.enum !== undefined && !(Array.isArray(s.enum) && s.enum.length)) fail('enum must be a non-empty array');
  if (s.required !== undefined && !(Array.isArray(s.required) && s.required.every((x) => typeof x === 'string'))) fail('required must be an array of names');
  if (s.additionalProperties !== undefined && typeof s.additionalProperties !== 'boolean') fail('additionalProperties must be true or false');
  if (s.properties !== undefined && !TYPES.object(s.properties)) fail('properties must be an object');
  if (s.items !== undefined && !TYPES.object(s.items)) fail('items must be one schema (tuples are not supported)');
  let pattern;
  if (s.pattern !== undefined) {
    if (typeof s.pattern !== 'string') fail('pattern must be a string');
    try { pattern = new RegExp(s.pattern, 'u'); } catch (e) { fail(`pattern does not compile: ${e.message}`); }
    // ponytail: heuristic ReDoS guard (a quantified group that is itself quantified, like (a+)+). Not a full analysis.
    if (/\([^()]*[+*][^()]*\)[+*{]/.test(s.pattern)) fail('pattern has a nested quantifier (risk of catastrophic backtracking)');
  }
  const properties = Object.create(null); // no prototype: a property named "constructor" is a plain key
  for (const [k, sub] of Object.entries(s.properties ?? {})) {
    if (k === '__proto__') fail('a property named "__proto__" is not allowed');
    properties[k] = compile(sub, `${path}.properties.${k}`);
  }
  return {
    types, pattern, properties,
    enum: s.enum, hasConst: Object.hasOwn(s, 'const'), const: s.const,
    required: s.required ?? [], additional: s.additionalProperties !== false,
    items: s.items === undefined ? null : compile(s.items, `${path}.items`),
    minLength: count('minLength'), maxLength: count('maxLength'), minItems: count('minItems'), maxItems: count('maxItems'),
    minimum: num('minimum'), maximum: num('maximum'), exclusiveMinimum: num('exclusiveMinimum'), exclusiveMaximum: num('exclusiveMaximum'),
  };
}

const same = (a, b) => a === b || (typeof a === 'object' && a !== null && JSON.stringify(a) === JSON.stringify(b));

function schemaErrors(c, v, path) {
  if (c.types.length && !c.types.some((t) => TYPES[t](v))) return [`${path}: expected ${c.types.join(' or ')}`];
  if (c.enum && !c.enum.some((e) => same(e, v))) return [`${path}: must be one of ${c.enum.map((e) => JSON.stringify(e)).join(', ')}`];
  if (c.hasConst && !same(c.const, v)) return [`${path}: must be ${JSON.stringify(c.const)}`];
  const errs = [];
  if (typeof v === 'string') {
    if (v.length > MAX_STRING) return [`${path}: longer than ${MAX_STRING} characters`];
    const len = [...v].length; // code points, as JSON Schema counts them
    if (c.minLength !== undefined && len < c.minLength) errs.push(`${path}: at least ${c.minLength} characters`);
    if (c.maxLength !== undefined && len > c.maxLength) errs.push(`${path}: at most ${c.maxLength} characters`);
    if (errs.length) return errs; // don't run the pattern on a string already rejected
    if (c.pattern && !c.pattern.test(v)) errs.push(`${path}: must match ${c.pattern.source}`);
  }
  if (typeof v === 'number') {
    if (c.minimum !== undefined && v < c.minimum) errs.push(`${path}: at least ${c.minimum}`);
    if (c.maximum !== undefined && v > c.maximum) errs.push(`${path}: at most ${c.maximum}`);
    if (c.exclusiveMinimum !== undefined && v <= c.exclusiveMinimum) errs.push(`${path}: more than ${c.exclusiveMinimum}`);
    if (c.exclusiveMaximum !== undefined && v >= c.exclusiveMaximum) errs.push(`${path}: less than ${c.exclusiveMaximum}`);
  }
  if (TYPES.object(v)) {
    for (const k of c.required) if (!Object.hasOwn(v, k) || v[k] === undefined) errs.push(`${path}.${k}: required`);
    for (const [k, val] of Object.entries(v)) {
      if (UNSAFE_KEYS.includes(k) && !Object.hasOwn(c.properties, k)) errs.push(`${path}.${k}: not allowed`);
      else if (Object.hasOwn(c.properties, k)) errs.push(...schemaErrors(c.properties[k], val, `${path}.${k}`));
      else if (!c.additional) errs.push(`${path}.${k}: not allowed`);
    }
  }
  if (Array.isArray(v)) {
    if (c.minItems !== undefined && v.length < c.minItems) errs.push(`${path}: at least ${c.minItems} items`);
    if (c.maxItems !== undefined && v.length > c.maxItems) errs.push(`${path}: at most ${c.maxItems} items`);
    if (c.items) v.forEach((x, i) => errs.push(...schemaErrors(c.items, x, `${path}[${i}]`)));
  }
  return errs;
}

export function checkArgs(tool, args) {
  if (tool.zod) {
    const r = tool.schema.safeParse(args);
    return r.success ? { ok: true, value: r.data } : { ok: false, error: r.error.issues.map((i) => `${['args', ...i.path].join('.')}: ${i.message}`).join('; ') };
  }
  // Validate and hand the tool a JSON copy: what the model can actually send, nothing a caller object smuggles in.
  let value;
  try {
    value = JSON.parse(JSON.stringify(args));
  } catch {
    return { ok: false, error: 'args: not JSON' };
  }
  const errs = schemaErrors(tool.compiled, value, 'args');
  return errs.length ? { ok: false, error: errs.join('; ') } : { ok: true, value };
}

// ---------- cost ----------

// Per 1M tokens. Sonnet 4.5 and Opus 4.6 published rates, until Sonnet 5 and Opus 5 rates exist (ADR 0008).
export const RATES = { 'claude-sonnet-5': { in: 3, out: 15 }, 'claude-opus-5': { in: 5, out: 25 } };
export const costUsd = (model, { in: i = 0, out = 0 }) => {
  const r = RATES[model] ?? RATES['claude-opus-5'];
  return Math.round((i * r.in + out * r.out) / 100) / 1e4; // 1/100 cent precision
};

// ---------- grounding ----------

export const ANSWER_RULES = `Tool results carry citation tokens like "c2:PROJ-12". When you have finished, reply with only this JSON:
{"summary": "one or two sentences", "claims": [{"text": "one fact or finding", "cites": ["c2:PROJ-12"]}]}
A write that a person approved or rejected returns a decision token (like "c3:decision"); cite it when you mention that outcome. A read that failed returns a failure token (like "c2:failed"); cite it only to say that the read failed, never as evidence of what the item contains. Every claim must cite at least one token from a tool result in this conversation. Claims without a valid token are dropped.`;

// A failed read's token (#44): it proves the agent tried and the read failed, nothing about the item's content.
export const isFailureCite = (t) => /^c\d+:failed$/.test(t);

const NOT_GROUNDED = 'No finding could be backed by the evidence the agent read.';
export const ungrounded = (summary) => ({ summary, claims: [], dropped: [], grounded: false });

/**
 * Keeps only claims whose every citation token came from a tool result the model received in this run.
 * The model's free summary is shown only when every claim it made survived; otherwise the shown summary
 * is built from the kept claims, so dropped facts can't come back through it.
 * Limit: a valid token proves the agent read that item, not that the item supports the claim.
 * Never throws: a reply that isn't JSON is ungrounded.
 */
export function ground(text, validCites) {
  let obj;
  try {
    obj = parseJson(text);
  } catch {
    return ungrounded(String(text ?? '').trim());
  }
  const valid = new Set(validCites);
  const claims = [];
  const dropped = [];
  for (const c of Array.isArray(obj.claims) ? obj.claims : []) {
    const text = typeof c?.text === 'string' ? c.text.trim() : '';
    const raw = typeof c?.cites === 'string' ? [c.cites] : Array.isArray(c?.cites) ? c.cites : [];
    const cites = raw.filter((t) => typeof t === 'string');
    const bad = cites.filter((t) => !valid.has(t));
    if (!text) dropped.push({ text: JSON.stringify(c?.text ?? null), reason: 'claim has no text' });
    else if (!cites.length || cites.length !== raw.length) dropped.push({ text, reason: 'no citation' });
    else if (bad.length) dropped.push({ text, reason: `unknown citation ${bad.join(', ')}` });
    // A failure token proves only that a read failed (#44). Mixed with evidence it could smuggle in content about
    // the item that wasn't read, so a mixed claim is dropped; a claim citing only failure tokens is kept as one.
    else if (cites.some(isFailureCite) && !cites.every(isFailureCite)) dropped.push({ text, reason: 'failure token mixed with evidence' });
    else claims.push({ text, cites, ...(cites.every(isFailureCite) && { failed: true }) });
  }
  const own = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  // The free summary needs at least one claim backed by a real read: failure claims alone can't support it.
  const backed = claims.some((c) => !c.failed);
  const summary = backed && !dropped.length && own ? own : claims.map((c) => c.text).join(' ') || NOT_GROUNDED;
  return { summary, claims, dropped, grounded: true };
}

// ---------- logs ----------

// Marketplace security requirement 6: no personal data in logs. A run's reason can hold a model or tool error
// (which may echo work item text, names or account IDs) or "cancelled by <accountId>". Logs get only the
// runtime's own fixed reasons; the full reason stays in the run record and the trace.
const SAFE_REASONS = /^(step budget of \d+ model calls used|token budget of \d+ used|daily cap of \d+ model calls reached|run history too large|answer cut at the output token limit|step keeps timing out: pushed \d+ times by sweep\(\) without progress|waiting for the queue; sweep\(\) will push it again)$/;
// ctx.log is for tools' own log lines. Only numbers, booleans and short token-like strings (keys, IDs of runs or
// tools, states) pass; free text is dropped, since it may hold names or work item text. Tag fields can't be
// overwritten.
const safeToken = (v) => (typeof v === 'string' && /^[\w.:/-]{1,64}$/.test(v) ? v : undefined);
const safeLogData = (data) => {
  const out = {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
  for (const [k, v] of Object.entries(data).slice(0, 20)) {
    if (!/^[A-Za-z_]\w{0,39}$/.test(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (safeToken(v) !== undefined) out[k] = v;
    else out[k] = '[dropped: not a short token]';
  }
  return out;
};

export const logReason = (reason) => {
  if (reason === undefined || reason === null) return undefined;
  const r = String(reason);
  if (SAFE_REASONS.test(r)) return r;
  if (r.startsWith('cancelled by ')) return 'cancelled';
  if (r.startsWith('could not queue the first step')) return 'could not queue the first step';
  if (/limit of \d+ tokens|token usage limit/i.test(r)) return 'model token limit reached';
  return 'error (see the run record)';
};

// ---------- runtime ----------

// A tool call's arguments as a plain object: parsed if a string, {} if missing or empty, null if anything else.
const argsObject = (a) => {
  if (a === undefined || a === null || a === '') return {};
  if (typeof a === 'string') {
    try {
      a = JSON.parse(a);
    } catch {
      return null;
    }
  }
  return typeof a === 'object' && a !== null && !Array.isArray(a) ? a : null;
};
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).map((p) => p?.text ?? '').join(''));
const excerpt = (v, n = 500) => {
  if (v === undefined || v === null) return undefined;
  let s;
  try {
    s = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  } catch {
    s = `[unencodable ${typeof v}]`; // circular or BigInt: never let a log or trace line throw
  }
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
const clip = (s) => (s.length > MAX_RESULT ? `${s.slice(0, MAX_RESULT)}…[cut at ${MAX_RESULT} chars]` : s);
// Inverted time so a key-ordered KVS query lists newest runs first.
const newRunId = (now) => `${(9e12 - now).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function createAgent({
  name,
  chat,
  kvs,
  queue,
  api,
  tools: toolList,
  system,
  policy = () => false, // ({ tool, args, run }) => true lets a `write` call run without approval
  canApprove, // ({ run, call, action, accountId }) => boolean; default: the person who started the run
  model = 'claude-sonnet-5',
  budget = {},
  dailyCap = 200, // model calls per install per day, shared with @codegeist/llm
  maxTokensPerCall = 4000,
  // Waits between retries of a failed first queue push (#22). Forge's queue returned a bare 400 for tens of
  // seconds after a deploy. 7 s fits a resolver (25 s); a trigger (55 s) can pass [2000, 5000, 15000] to start().
  pushRetryDelaysMs = [2000, 5000],
  maxSweeps = 3,
  precheckTimeoutMs = 15_000, // a write tool's precheck must answer within this, or the call is refused (#47) // a run sweep() has pushed this often without progress fails ("step keeps timing out")
  now = () => Date.now(),
  log: rawLog = (line) => console.log(JSON.stringify(line)),
}) {
  // Logging never breaks a run: a throwing logger or an unencodable line is dropped.
  const log = (line) => { try { rawLog(line); } catch {} };
  if (!NAME.test(name?.replace(/-/g, '_') ?? '')) throw new Error('createAgent: name must be kebab or snake case');
  const tools = defineTools(toolList);
  const mayDecide = canApprove ?? (({ run, accountId }) => accountId === run.startedBy);
  const hasWrites = [...tools.values()].some((t) => t.effect !== 'read');
  const specs = [...tools.values()].map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
  const maxSteps = budget.maxSteps ?? 12;
  const maxTokens = budget.maxTokens ?? 300_000;
  const K = {
    run: (id) => `agent:${name}:r:${id}`,
    msgs: (id) => `agent:${name}:m:${id}`,
    decision: (id, callId) => `agent:${name}:d:${id}:${callId}`,
    cancel: (id) => `agent:${name}:x:${id}`,
    pending: (id = '') => `agent:${name}:p:${id}`, // index of runs not yet finished, read by sweep()
    trace: (id, n = '') => `agent:${name}:t:${id}:${n === '' ? '' : String(n).padStart(6, '0')}`,
  };
  // Audit events are buffered on the run and written by save(), so a retried step rewrites them in place.
  const event = (run, kind, data) => (run.events ??= []).push({ kind, at: new Date(now()).toISOString(), ...data });
  // Messages and the run are two KVS values. Messages are written first and the run record says how many
  // count (msgCount), so a save that fails halfway leaves the old state intact.
  // ponytail: whole history in one value; the run stops at MAX_HISTORY_BYTES. Split per step if runs need more.
  const load = async (id) => {
    const run = await kvs.get(K.run(id));
    return [run, ((await kvs.get(K.msgs(id))) ?? []).slice(0, run?.msgCount ?? 0)];
  };
  const save = async (run, msgs) => {
    run.updatedAt = new Date(now()).toISOString();
    const events = run.events ?? [];
    delete run.events;
    run.traceSeq ??= 0;
    // Events are written before the run record. If the save fails, trace() ignores numbers at or past the
    // stored traceSeq, and the retry overwrites them.
    for (const e of events) await kvs.set(K.trace(run.id, run.traceSeq++), e, { ttl: TRACE_TTL });
    if (msgs) {
      await kvs.set(K.msgs(run.id), msgs);
      run.msgCount = msgs.length;
    }
    await kvs.set(K.run(run.id), run);
    if (TERMINAL.includes(run.status)) await kvs.delete(K.pending(run.id));
    else await kvs.set(K.pending(run.id), 1);
  };
  const enqueue = (run, delayInSeconds) => queue.push({ body: { agent: name, runId: run.id, step: run.step }, ...(delayInSeconds && { delayInSeconds }) });
  // One invocation per step. A second copy of the same job (Forge can deliver twice) finds the lease and stops.
  // ponytail: an expired lease is taken over with a plain set, so two takeovers in the same instant could both run.
  async function lease(run) {
    const key = `agent:${name}:lock:${run.id}:${run.step}`;
    const until = now() + LEASE_MS;
    try {
      await kvs.set(key, until, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 1, unit: 'DAYS' } });
    } catch (e) {
      if (!isTaken(e) || (await kvs.get(key)) > now()) return null;
      await kvs.set(key, until, { ttl: { value: 1, unit: 'DAYS' } });
    }
    return { release: () => kvs.delete(key) };
  }

  function ctxFor(run, call) {
    return {
      runId: run.id,
      callId: call.callId,
      input: run.input,
      idempotencyKey: `${run.id}:${call.callId}`,
      approvedBy: call.decidedBy ?? null, // accountId of the approver; null when the policy allowed the call
      asApp: () => api.asApp(),
      // Steps run in a queue consumer with no user session, so this is offline impersonation of the person
      // who started the run. The app's scopes need allowImpersonation: true (shared ADR 0009).
      asUser: () => {
        if (!run.startedBy) throw new Error('this run has no user (startedBy): use asApp()');
        return api.asUser(run.startedBy);
      },
      // Tokens become citable only once the model has received them (see toolStep).
      cite: (id) => {
        if (['decision', 'failed'].includes(String(id))) throw new Error(`"${id}" is reserved by the runtime`);
        const token = `${call.callId}:${id}`;
        (call.cites ??= []).push(token);
        return token;
      },
      log: (msg, data) => log({ ...safeLogData(data), msg: safeToken(msg) ?? 'tool log', agent: name, runId: run.id, callId: call.callId }),
    };
  }

  function finish(run, status, fields) {
    Object.assign(run, { status, calls: [] }, fields);
    // What was actually proposed and decided comes from the run record, not from the model (#24).
    if (run.answer) run.answer.actions = run.actions ?? [];
    event(run, 'finished', { status, reason: run.reason, answer: run.answer, modelCalls: run.modelCalls });
    log({ agent: name, runId: run.id, status, reason: logReason(run.reason), usage: run.usage, costUsd: run.costUsd });
  }

  // One model call. Plans the tool calls it asks for; running them is the next step,
  // so every call is stored (with its callId) before it runs.
  async function modelStep(run, msgs) {
    const stop = (reason) => finish(run, 'stopped', { reason, answer: partial(msgs) });
    if (run.modelCalls >= maxSteps) return stop(`step budget of ${maxSteps} model calls used`);
    if (run.usage.in + run.usage.out >= maxTokens) return stop(`token budget of ${maxTokens} used`);
    // Each model call takes a slot, retries of 429/5xx included: they reach the model too.
    const slot = await claimDailySlot(kvs, { cap: dailyCap, now: () => new Date(now()) }).catch((e) => { throw Object.assign(e, { storage: true }); });
    if (!slot) return stop(`daily cap of ${dailyCap} model calls reached`);
    const t0 = now();
    const res = await chat({
      model: run.model,
      messages: [{ role: 'system', content: [system, ANSWER_RULES].filter(Boolean).join('\n\n') }, ...msgs],
      max_completion_tokens: maxTokensPerCall,
      ...(specs.length && { tools: specs, tool_choice: 'auto' }),
    });
    const msg = res?.choices?.[0]?.message ?? {};
    const usage = { in: res?.usage?.input_tokens ?? 0, out: res?.usage?.output_tokens ?? 0 };
    run.modelCalls += 1;
    run.usage = { in: run.usage.in + usage.in, out: run.usage.out + usage.out };
    run.costUsd = costUsd(run.model, run.usage);
    log({ agent: name, runId: run.id, step: run.step, model: run.model, ms: now() - t0, tokensIn: usage.in, tokensOut: usage.out, costUsd: costUsd(run.model, usage) });

    // Every call gets an id and a name, so each stored tool_use has a matching tool result (#28).
    const seen = new Set();
    const toolCalls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).map((tc, i) => {
      const t = typeof tc === 'object' && tc !== null ? tc : {};
      let id = t.id || `call_${run.step}_${i}`;
      if (seen.has(id)) id = `${id}_${i}`; // ids must be unique, or results can't pair
      seen.add(id);
      return { ...t, id, type: t.type ?? 'function', function: { name: t.function?.name || 'missing_tool_name', arguments: t.function?.arguments } };
    });
    // Forge rejects an empty text block, so a turn with only tool calls gets no text part.
    // Stored arguments are always a JSON string of an object, the shape Forge's chat API returns and requires:
    // an object fails ("Cannot deserialize value of type String from Object"), and a string that isn't a JSON
    // object fails ("tool_use.input: Input should be a valid dictionary"). Refused calls get "{}"; the refusal
    // stays the tool result (#28).
    const asJson = (a) => { try { return JSON.stringify(argsObject(a) ?? {}); } catch { return '{}'; } }; // BigInt or circular
    const stored = toolCalls.map((tc) => ({ ...tc, function: { ...tc.function, arguments: asJson(tc.function?.arguments) } }));
    msgs.push({ role: 'assistant', content: textOf(msg.content).trim() ? textOf(msg.content) : [], ...(stored.length && { tool_calls: stored }) });
    run.calls = toolCalls.map((tc, i) => (i < MAX_CALLS_PER_TURN ? planCall(run, tc) : { callId: `c${++run.callCount}`, id: tc.id, name: tc.function?.name, state: 'error', error: `at most ${MAX_CALLS_PER_TURN} tool calls per turn` }));
    const modelMs = now() - t0; // before the prechecks, so the trace shows model latency only
    await Promise.all(run.calls.map((call) => precheck(run, call)));
    event(run, 'model', {
      model: run.model, ms: modelMs, tokensIn: usage.in, tokensOut: usage.out, costUsd: costUsd(run.model, usage),
      text: excerpt(textOf(msg.content)), planned: run.calls.map(({ callId, name: tool, args, state }) => ({ callId, tool, args, state })),
    });
    if (toolCalls.length) return;
    const cut = ['length', 'max_tokens'].includes(res.choices[0].finish_reason);
    if (cut) finish(run, 'stopped', { answer: ungrounded('The answer was cut at the output token limit.'), reason: 'answer cut at the output token limit' });
    else finish(run, 'done', { answer: ground(textOf(msg.content), run.cites) });
  }

  function planCall(run, tc) {
    const callId = `c${++run.callCount}`;
    const base = { callId, id: tc.id, name: tc.function?.name };
    const tool = tools.get(base.name);
    if (!tool) return { ...base, state: 'error', error: `unknown tool "${base.name}". Tools: ${[...tools.keys()].join(', ')}` };
    const args = argsObject(tc.function?.arguments);
    if (!args) return { ...base, state: 'error', error: 'the arguments you sent were not a JSON object, so they were dropped and the tool did not run' };
    const chk = checkArgs(tool, args);
    if (!chk.ok) return { ...base, args, state: 'error', error: `invalid arguments: ${chk.error}` };
    const call = { ...base, effect: tool.effect, args: chk.value };
    return { ...call, state: tool.effect === 'read' || (tool.effect === 'write' && allowed(call, run)) ? 'allowed' : 'ask' };
  }

  // A write tool's optional precheck(args, ctx) runs before an approval is created (#47), so a person is never
  // asked to approve a change the tool's own rule would refuse. Return a non-empty string (the reason) to refuse;
  // anything else falsy or true goes ahead, so `cond && 'reason'` works. A throw or a timeout also refuses: if
  // the rule can't be checked, nobody is asked. The refusal goes back to the model as the tool result. run()
  // must still enforce the rule: things change between the precheck and the write, and sibling calls in one
  // turn are checked independently. A precheck may run more than once per call (a step retry): keep it read-only.
  async function precheck(run, call) {
    const tool = tools.get(call.name);
    if (!tool?.precheck || !['allowed', 'ask'].includes(call.state)) return;
    let verdict;
    try {
      // Copies: the precheck can't change what gets approved or the run's input.
      const ctx = { ...ctxFor(run, call), input: JSON.parse(JSON.stringify(run.input ?? {})), cite: () => { throw new Error('precheck cannot cite'); } };
      let timer;
      verdict = await Promise.race([
        Promise.resolve().then(() => tool.precheck(JSON.parse(JSON.stringify(call.args)), ctx)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${precheckTimeoutMs} ms`)), precheckTimeoutMs); }),
      ]).finally(() => clearTimeout(timer)); // don't leave a 15 s timer keeping the invocation alive
    } catch (e) {
      log({ agent: name, runId: run.id, callId: call.callId, tool: call.name, msg: 'precheck could not run', errorType: e?.name ?? 'Error' });
      verdict = 'the check could not run right now; try again later'; // fail closed, and keep raw errors away from the model
    }
    if (verdict === undefined || verdict === null || typeof verdict === 'boolean') return;
    const reason = typeof verdict === 'string' && verdict.trim() ? verdict.trim() : 'the precheck returned an unexpected value';
    Object.assign(call, { state: 'error', error: `refused before approval: ${excerpt(reason)}` });
    log({ agent: name, runId: run.id, callId: call.callId, tool: call.name, msg: 'precheck refused' }); // the app's reason may name people; it's in the trace
  }

  function allowed(call, run) {
    try {
      return policy({ tool: tools.get(call.name), args: call.args, run }) === true;
    } catch {
      return false; // a broken policy asks a person
    }
  }

  // Runs every decided call. Tool results go back to the model; tool errors don't stop the run.
  // Calls still waiting for a person park the run in awaiting_approval.
  // Saves after each call, so a crash part-way through reruns only the calls not yet saved.
  async function toolStep(run, msgs) {
    for (const call of run.calls) {
      if (call.done || call.state === 'ask') continue;
      if (await kvs.get(K.cancel(run.id))) throw Object.assign(new Error('cancelled'), { cancelled: true });
      let out;
      let content;
      if (call.state === 'error') out = { error: call.error };
      else if (call.state === 'rejected') out = { denied: true, reason: call.reason ?? 'rejected by a person' };
      else {
        try {
          out = { result: (await tools.get(call.name).run(call.args, ctxFor(run, call))) ?? null };
        } catch (e) {
          out = { error: String(e?.message ?? e) };
        }
        try {
          content = JSON.stringify({ id: call.callId, ...out });
        } catch (e) {
          // The tool worked but its result can't be encoded (circular, BigInt). Still a success.
          out = { result: `[result could not be encoded: ${e.message}]` };
        }
      }
      // A decided call gets a citable decision, approved or rejected, so the answer can mention it (#24).
      const decision = call.decidedBy && { cite: `${call.callId}:decision`, approved: call.state !== 'rejected', by: call.decidedBy, at: call.decidedAt, ...(call.reason && { reason: call.reason }) };
      if (decision) content = JSON.stringify({ id: call.callId, decision, ...out }); // decision first, so a cut result keeps it
      // A read that ran and failed gets a citable failure token, so "could not open X" can survive grounding (#44).
      // Refused calls (bad arguments, unknown tool) didn't try to read anything and get none.
      const failed = call.effect === 'read' && call.state !== 'error' && out.error ? `${call.callId}:failed` : null;
      if (failed) content = JSON.stringify({ id: call.callId, failed, ...out });
      content ??= JSON.stringify({ id: call.callId, ...out });
      const sent = clip(content);
      // Citable only if it reached the model and the call didn't fail: it proves the decision, and for an approval, that the write ran.
      if (decision && !out.error && sent.includes(decision.cite) && !run.cites.includes(decision.cite)) run.cites.push(decision.cite);
      if (failed && sent.includes(failed) && !run.cites.includes(failed)) run.cites.push(failed);
      msgs.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: sent });
      // Only tokens of a successful call that survived the cut can be cited.
      if (!out.error && !out.denied) for (const t of call.cites ?? []) if (sent.includes(t) && !run.cites.includes(t)) run.cites.push(t);
      delete call.cites;
      Object.assign(call, { done: true, ok: !out.error && !out.denied, ...(out.error && { error: out.error }) });
      if (call.effect && call.effect !== 'read' && call.state !== 'error') {
        (run.actions ??= []).push({
          callId: call.callId, tool: call.name, effect: call.effect, args: JSON.stringify(call.args).length > 500 ? excerpt(call.args) : call.args,
          decision: decision ? (decision.approved ? 'approved' : 'rejected') : 'allowed by policy',
          by: call.decidedBy ?? null, at: call.decidedAt ?? null, ...(call.reason && { reason: call.reason }),
          ok: call.ok, ...(out.error && { error: excerpt(out.error) }), ...(out.result?.readBack !== undefined && { readBack: excerpt(out.result.readBack) }),
          ...(decision && { cite: decision.cite }),
        });
      }
      event(run, 'tool', { callId: call.callId, tool: call.name, effect: call.effect, args: call.args, ok: call.ok, denied: !!out.denied, error: excerpt(out.error), readBack: excerpt(out.result?.readBack) });
      log({ agent: name, runId: run.id, callId: call.callId, tool: call.name, ok: call.ok });
      await save(run, msgs).catch((e) => { throw Object.assign(e, { storage: true }); });
    }
    if (run.calls.some((c) => c.state === 'ask')) run.status = 'awaiting_approval';
    else run.calls = [];
  }

  // A decision is its own KVS key, written once (FAIL_IF_EXISTS): the first click wins and nothing else in
  // the run record is touched. The next step merges decisions under its lease.
  async function decide(runId, callId, approved, { accountId, reason } = {}) {
    const [run] = await load(runId);
    if (!run) throw new Error(`no run ${runId}`);
    const call = run.calls.find((c) => c.callId === callId) ?? null;
    if (!accountId || !(await mayDecide({ run, call, action: approved ? 'approve' : 'reject', accountId }))) {
      throw new Error('not allowed to approve or reject this call');
    }
    if (run.status !== 'awaiting_approval' || call?.state !== 'ask') return { ignored: true, status: run.status };
    const d = { approved, by: accountId, at: new Date(now()).toISOString(), ...(reason && { reason: String(reason).slice(0, 500) }) };
    try {
      await kvs.set(K.decision(runId, callId), d, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
    } catch (e) {
      if (!isTaken(e)) throw e;
      await enqueue(run); // already decided; queue again in case the first push was lost
      return { ignored: true, status: run.status };
    }
    log({ agent: name, runId, callId, tool: call.name, approved }); // no account ID in logs (Marketplace security req. 6); the run record keeps who
    await enqueue(run);
    return { recorded: true };
  }

  // Copies stored decisions onto the waiting calls. Returns true if any changed.
  async function mergeDecisions(run) {
    let changed = false;
    for (const call of run.calls.filter((c) => c.state === 'ask')) {
      const d = await kvs.get(K.decision(run.id, call.callId));
      if (!d) continue;
      Object.assign(call, { state: d.approved ? 'approved' : 'rejected', decidedBy: d.by, decidedAt: d.at, ...(d.reason && { reason: d.reason }) });
      run.approvals.push({ callId: call.callId, tool: call.name, args: call.args, ...d });
      event(run, 'decision', { callId: call.callId, tool: call.name, args: call.args, approved: d.approved, by: d.by, reason: d.reason, at: d.at });
      changed = true;
    }
    return changed;
  }

  // Stopped, cancelled and failed runs: the last thing the model said, marked ungrounded.
  const partial = (msgs) => ungrounded(`Partial: ${textOf([...msgs].reverse().find((m) => m.role === 'assistant' && textOf(m.content))?.content) || 'no answer yet'}`);

  const agentApi = {
    tools,

    async start({ goal, input = {}, startedBy = null, model: runModel, pushRetryDelaysMs: delays = pushRetryDelaysMs }) {
      if (startedBy !== null && (typeof startedBy !== 'string' || !startedBy)) throw new Error('startedBy must be an account ID string from the Forge context');
      if (!startedBy && hasWrites && !canApprove) throw new Error('a run without startedBy needs a canApprove option, or nobody can approve its writes');
      const run = {
        id: newRunId(now()),
        goal,
        input,
        startedBy,
        model: runModel ?? model,
        status: 'queued',
        step: 0,
        modelCalls: 0,
        callCount: 0,
        calls: [],
        cites: [],
        approvals: [],
        usage: { in: 0, out: 0 },
        costUsd: 0,
        createdAt: new Date(now()).toISOString(),
      };
      event(run, 'started', { goal, by: startedBy });
      await save(run, [{ role: 'user', content: goal }]);
      // If every try fails, the run stays queued (not failed), and sweep() pushes it again later, so a run
      // started by a webhook or trigger isn't lost. @forge/events keeps only the body's message, code and details.
      const detail = (e) => ({ errorType: e?.name ?? 'Error', errorCode: e?.errorCode }); // no message or details text in logs
      for (let attempt = 0; ; attempt++) {
        try {
          await enqueue(run);
          return { runId: run.id, queued: true };
        } catch (e) {
          const wait = delays[attempt];
          log({ agent: name, runId: run.id, msg: wait === undefined ? 'queue push failed; left queued for sweep()' : `queue push failed; retrying in ${wait} ms`, attempt: attempt + 1, ...detail(e) });
          if (wait === undefined) break;
          await new Promise((r) => setTimeout(r, wait));
        }
      }
      run.reason = 'waiting for the queue; sweep() will push it again';
      await save(run);
      return { runId: run.id, queued: false };
    },

    // Queue consumer. One call = one step. Duplicate or stale jobs are ignored.
    async step(event) {
      const { runId, step } = event?.body ?? event ?? {};
      const [run, msgs] = await load(runId);
      if (!run || run.step !== step || !['queued', 'running', 'awaiting_approval'].includes(run.status)) return { ignored: true };
      const held = await lease(run);
      if (!held) return { ignored: true, reason: 'step already running' };
      const cancel = await kvs.get(K.cancel(run.id));
      if (run.status === 'awaiting_approval' && !cancel) {
        const changed = await mergeDecisions(run);
        const waiting = run.calls.filter((c) => c.state === 'ask');
        if (waiting.length) {
          try {
            if (changed) await save(run);
          } finally {
            await held.release();
          }
          // A decision written while this step held the lease had its job ignored: queue it again.
          for (const c of waiting) if (await kvs.get(K.decision(run.id, c.callId))) return enqueue(run).then(() => ({ status: run.status }));
          return { status: run.status };
        }
      }
      run.status = 'running';
      if (run.reason?.startsWith('waiting for the queue')) delete run.reason;
      let delay;
      try {
        if (cancel) throw Object.assign(new Error('cancelled'), { cancelled: true });
        if (run.calls.length) await toolStep(run, msgs);
        else await modelStep(run, msgs);
        run.sweeps = 0; // the step made progress
        if (run.status === 'running' && Buffer.byteLength(JSON.stringify(msgs)) > MAX_HISTORY_BYTES) {
          finish(run, 'stopped', { reason: 'run history too large', answer: partial(msgs) });
        }
      } catch (e) {
        if (e?.cancelled) {
          const c = (await kvs.get(K.cancel(run.id))) ?? {};
          finish(run, 'cancelled', { reason: `cancelled by ${c.by}`, answer: partial(msgs) });
        } else if (e?.storage) {
          await held.release().catch(() => {}); // let Forge's retry of this job run the step again
          throw e;
        } else if ([429, 500, 502, 503, 504, 529].includes(e?.status ?? e?.statusCode ?? e?.context?.status) && (run.retries ?? 0) < RETRIES) {
          run.retries = (run.retries ?? 0) + 1; // transient model error: run this step again later
          delay = 30 * run.retries;
        } else finish(run, 'failed', { reason: String(e?.message ?? e), answer: partial(msgs) });
      }
      if (!delay) run.step += 1;
      try {
        await save(run, msgs);
        if (run.status === 'running') await enqueue(run, delay);
      } catch (e) {
        // KVS or the queue is down. Free the lease and throw, so a Forge retry of this job can run the step again.
        // If the save worked and only the push failed, sweep() pushes the next step later.
        await held.release().catch(() => {});
        throw e;
      }
      if (delay) await held.release(); // the same step runs again later
      return { status: run.status };
    },

    approve: (runId, callId, who) => decide(runId, callId, true, who),
    reject: (runId, callId, who) => decide(runId, callId, false, who),

    // Writes a cancel marker the step checks before every model and tool call, then queues a step to finish it.
    async cancel(runId, { accountId } = {}) {
      const [run] = await load(runId);
      if (!run) throw new Error(`no run ${runId}`);
      if (!accountId || !(await mayDecide({ run, call: null, action: 'cancel', accountId }))) throw new Error('not allowed to cancel this run');
      if (!['queued', 'running', 'awaiting_approval'].includes(run.status)) return { ignored: true, status: run.status };
      await kvs.set(K.cancel(runId), { by: accountId, at: new Date(now()).toISOString() }, { ttl: { value: 30, unit: 'DAYS' } });
      await enqueue(run);
      return { status: 'cancelling' };
    },

    // Re-queues a run whose queue job was lost (Forge gave up retrying, or a push failed). Safe to repeat.
    async resume(runId) {
      const [run] = await load(runId);
      if (!run || !['queued', 'running', 'awaiting_approval'].includes(run.status)) return { ignored: true };
      await enqueue(run);
      return { status: run.status };
    },

    async get(runId) {
      const [run] = await load(runId);
      return run ?? null;
    },

    // The "Agent run" timeline for AgentTimeline, with each tool's describe(args, ctx) applied (#51). Call it from
    // a resolver after checking access. ctx.asUser() is the person viewing; ctx.asApp() is the app.
    // Pass the resolver's api (`agent.view(runId, { api })`) so asUser() is the person viewing; without it the
    // agent's own api is used. Use asUser() for lookups whose text the viewer must be allowed to see.
    async view(runId, { timeoutMs, api: viewerApi = api } = {}) {
      const run = await kvs.get(K.run(runId));
      if (!run) return null;
      const ctx = { runId, input: run.input, asApp: () => viewerApi.asApp(), asUser: () => viewerApi.asUser() };
      return describeRows(timelineRows(run, await agentApi.trace(runId)), tools, ctx, { timeoutMs, log: (l) => log({ agent: name, runId, ...l }) });
    },

    // Audit trail of a run, oldest first, kept 90 days. Resolvers must check access before returning it.
    async trace(runId) {
      const run = await kvs.get(K.run(runId));
      const out = [];
      let cursor;
      do {
        let q = kvs.query().where('key', { condition: 'BEGINS_WITH', values: [K.trace(runId)] }).limit(100);
        if (cursor) q = q.cursor(cursor);
        const res = await q.getMany();
        out.push(...res.results.filter((r) => Number(r.key.slice(-6)) < (run?.traceSeq ?? 0)).map((r) => r.value));
        cursor = res.nextCursor;
      } while (cursor);
      return out;
    },

    // Call from a scheduled trigger (every 5 minutes), once per agent name. Pushes again any unfinished run that
    // hasn't moved for longer than a step can take, so a lost push or a lost job doesn't leave it stuck:
    // queued and running runs, and runs waiting for approval that already have a decision or a cancel stored.
    // A duplicate job finds the step lease or a newer step and stops. A run pushed maxSweeps times without
    // progress fails, so a step that keeps timing out doesn't rerun forever. Worst-case delay: olderThanMs
    // plus the trigger interval, about 10.5 minutes.
    async sweep({ olderThanMs = LEASE_MS } = {}) {
      let pushed = 0;
      let failed = 0;
      let cursor;
      do {
        let q = kvs.query().where('key', { condition: 'BEGINS_WITH', values: [K.pending()] }).limit(100);
        if (cursor) q = q.cursor(cursor);
        const page = await q.getMany();
        cursor = page.nextCursor;
        for (const { key } of page.results) {
          const id = key.slice(K.pending().length);
          const r = await kvs.get(K.run(id));
          if (!r || TERMINAL.includes(r.status)) { await kvs.delete(key); continue; }
          if (now() - Date.parse(r.updatedAt) <= olderThanMs) continue;
          if (r.status === 'awaiting_approval') {
            let ready = !!(await kvs.get(K.cancel(id)));
            for (const c of r.calls.filter((x) => x.state === 'ask')) ready ||= !!(await kvs.get(K.decision(id, c.callId)));
            if (!ready) continue; // waiting for people, not for the queue
          }
          if ((r.sweeps ?? 0) >= maxSweeps) {
            finish(r, 'failed', { reason: `step keeps timing out: pushed ${r.sweeps} times by sweep() without progress` });
            await save(r);
            failed += 1;
            continue;
          }
          // Count the push without touching updatedAt, so the run stays visibly stale until a step moves it.
          await kvs.set(K.run(id), { ...r, sweeps: (r.sweeps ?? 0) + 1 });
          await enqueue(r).then(() => { pushed += 1; log({ agent: name, runId: id, msg: 'sweep pushed a stuck run', status: r.status, step: r.step, sweeps: (r.sweeps ?? 0) + 1 }); })
            .catch((e) => log({ agent: name, runId: id, msg: 'sweep push failed', errorType: e?.name ?? 'Error', errorCode: e?.errorCode }));
        }
      } while (cursor);
      return { pushed, failed };
    },

    async list({ limit = 20 } = {}) {
      const res = await kvs.query().where('key', { condition: 'BEGINS_WITH', values: [`agent:${name}:r:`] }).limit(limit).getMany();
      return res.results.map((r) => r.value);
    },
  };
  return agentApi;
}

// ---------- timeline ----------

const toneOf = { started: 'default', looked: 'default', proposed: 'moved', approved: 'success', rejected: 'removed', changed: 'success', failed: 'removed', done: 'success', stopped: 'moved', cancelled: 'removed', claim: 'success', dropped: 'moved', unread: 'moved' };

/**
 * Rows for the "Agent run" timeline: looked at, proposed, approved by, changed, read back.
 * Pure, so apps can test it and render it with timeline.jsx or their own UI.
 */
export function timelineRows(run, trace) {
  const rows = [];
  const row = (kind, label, text, at) => rows.push({ kind, label, text, at, tone: toneOf[kind] ?? 'default' });
  for (const e of trace) {
    if (e.kind === 'started') row('started', 'Started', e.goal, e.at);
    else if (e.kind === 'model') {
      for (const p of e.planned) if (p.state === 'ask') { row('proposed', `Proposed ${p.tool}`, JSON.stringify(p.args), e.at); Object.assign(rows.at(-1), { tool: p.tool, args: p.args }); }
    } else if (e.kind === 'decision') {
      row(e.approved ? 'approved' : 'rejected', e.approved ? 'Approved by' : 'Rejected by', `${e.tool}${e.reason ? `: ${e.reason}` : ''}`, e.at);
      rows.at(-1).by = e.by; // an account ID: render it with the UI Kit User component, not as text (#23)
    }
    else if (e.kind === 'tool') {
      if (e.denied) continue;
      if (!e.ok && String(e.error).startsWith('refused before approval')) row('stopped', `Refused ${e.tool}`, e.error, e.at);
      else if (!e.ok) row('failed', `Failed ${e.tool}`, e.error, e.at);
      else if (e.effect === 'read') { row('looked', `Looked at ${e.tool}`, JSON.stringify(e.args), e.at); Object.assign(rows.at(-1), { tool: e.tool, args: e.args }); }
      else {
        row('changed', `Changed: ${e.tool}`, JSON.stringify(e.args), e.at);
        Object.assign(rows.at(-1), { tool: e.tool, args: e.args });
        if (e.readBack) row('changed', 'Read back', e.readBack, e.at);
      }
    } else if (e.kind === 'finished') {
      row(e.status === 'done' ? 'done' : e.status === 'failed' ? 'failed' : e.status, e.status === 'done' ? 'Answered' : `${e.status[0].toUpperCase()}${e.status.slice(1)}`, e.reason ?? e.answer?.summary, e.at);
      for (const c of e.answer?.claims ?? []) row(c.failed ? 'unread' : 'claim', c.failed ? 'Could not read' : 'Found', `${c.text} [${c.cites.join(', ')}]`, e.at);
      for (const d of e.answer?.dropped ?? []) row('dropped', 'Dropped', `${d.text} (${d.reason})`, e.at);
      // No badge when the model never answered, so there is nothing to ground (#39): stopped by the daily cap or
      // a budget before any call, cancelled before the first step, or the first call failed. modelCalls counts
      // successful model responses. Older trace events have no modelCalls and keep the badge.
      if (e.answer?.grounded === false && e.modelCalls !== 0) row('dropped', 'Not grounded', 'No citations were checked for this answer.', e.at);
    }
  }
  const pending = (run?.calls ?? []).filter((c) => c.state === 'ask').map((c) => ({ callId: c.callId, tool: c.name, effect: c.effect, args: c.args, text: JSON.stringify(c.args) }));
  return { rows, pending, status: run?.status, usage: run?.usage, costUsd: run?.costUsd };
}

/**
 * Replaces the raw JSON of tool arguments in a view with each tool's describe(args, ctx) (#51), so approvers
 * read "Reassign DKD-3 to Ann Lee", not {"key":"DKD-3","accountId":"712020:..."}. Runs server-side, where the
 * app can resolve names and titles. Falls back to the JSON when a tool has no describe, it throws, it returns
 * anything but a non-empty string, or it takes longer than timeoutMs. Same arguments are described once.
 */
export async function describeRows(view, tools, ctx = {}, { timeoutMs = 3000, concurrency = 6, log = () => {} } = {}) {
  const cache = new Map();
  const describe = (tool, args) => {
    const fn = tools.get(tool)?.describe;
    if (!fn) return Promise.resolve(null);
    const key = `${tool} ${JSON.stringify(args)}`;
    if (!cache.has(key)) {
      let timer;
      cache.set(key, Promise.race([
        Promise.resolve().then(() => fn(JSON.parse(JSON.stringify(args ?? {})), { ...ctx })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs); }),
      ]).then(
        (t) => (typeof t === 'string' && t.trim() ? excerpt(t.replace(/\s+/g, ' ').trim()) : null), // one line: no fake extra UI lines
        (e) => { try { log({ msg: 'describe failed; showing the arguments', tool, errorType: e?.name ?? 'Error' }); } catch {} return null; },
      ).finally(() => clearTimeout(timer)));
    }
    return cache.get(key);
  };
  // A few at a time, so a long run doesn't fire dozens of Jira lookups at once.
  const todo = [...view.rows, ...view.pending].filter((r) => r.tool && r.args !== undefined);
  for (let i = 0; i < todo.length; i += concurrency) {
    await Promise.all(todo.slice(i, i + concurrency).map(async (r) => {
      const text = await describe(r.tool, r.args);
      if (text) r.text = text;
    }));
  }
  for (const r of view.rows) delete r.args; // rows only need their text; pending keeps args for the approval details
  return view;
}
