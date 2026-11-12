// In-memory stand-ins for @forge/kvs, @forge/events and @forge/llm, for tests and replay evals.

export function memoryKvs() {
  const m = new Map();
  const clone = (v) => (v === undefined ? undefined : structuredClone(v));
  return {
    map: m,
    async get(k) { return clone(m.get(k)); },
    async set(k, v, opts) {
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) throw Object.assign(new Error('key exists'), { code: 'KEY_ALREADY_EXISTS', responseDetails: { status: 409 } });
      m.set(k, clone(v));
    },
    async delete(k) { m.delete(k); },
    query() {
      let prefix = '';
      let n = 20;
      let from = 0;
      const q = {
        where(_, c) { prefix = c.values[0]; return q; },
        limit(x) { n = x; return q; },
        cursor(c) { from = Number(c); return q; },
        async getMany() {
          const keys = [...m.keys()].filter((k) => k.startsWith(prefix)).sort();
          const results = keys.slice(from, from + n).map((key) => ({ key, value: clone(m.get(key)) }));
          return { results, ...(from + n < keys.length && { nextCursor: String(from + n) }) };
        },
      };
      return q;
    },
  };
}

export function memoryQueue() {
  const jobs = [];
  return { jobs, async push(job) { jobs.push(structuredClone(job)); } };
}

// Runs queued jobs until the queue is empty (or `max` jobs). Returns the jobs it ran.
export async function drain(agent, queue, max = 100) {
  const ran = [];
  while (queue.jobs.length && ran.length < max) {
    const job = queue.jobs.shift();
    ran.push(job);
    await agent.step(job);
  }
  return ran;
}

// Fake @forge/llm chat that returns scripted replies in order and records each request.
export function scriptedChat(replies) {
  const queue = [...replies];
  const requests = [];
  const chat = async (req) => {
    checkForgeRequest(req);
    requests.push(structuredClone(req));
    if (!queue.length) throw new Error('scriptedChat: no more replies');
    const r = queue.shift();
    return typeof r === 'function' ? r(req) : r;
  };
  return Object.assign(chat, { requests, remaining: () => queue.length });
}

/**
 * Rejects a request the way Forge's chat API does (checked on Forge, 2026-11-12), so replay tests catch it:
 * - tool_calls[].function.arguments must be a string holding a JSON object;
 * - every assistant tool call needs a tool result before the next assistant or user message;
 * - no empty text content.
 */
export function checkForgeRequest(req) {
  const fail = (msg) => { throw new Error(`Forge would reject this request: ${msg}`); };
  const msgs = req?.messages ?? [];
  let open = new Set();
  msgs.forEach((m, i) => {
    if (m.content === '') fail(`messages.${i}: text content blocks must be non-empty`);
    if (m.role === 'assistant' || m.role === 'user') {
      if (open.size) fail(`messages.${i}: tool calls ${[...open].join(', ')} have no tool result`);
    }
    if (m.role === 'assistant') {
      for (const [j, tc] of (m.tool_calls ?? []).entries()) {
        const a = tc?.function?.arguments;
        if (typeof a !== 'string') fail(`messages.${i}.tool_calls.${j}.function.arguments: Cannot deserialize value of type String from ${a === null ? 'null' : typeof a}`);
        let parsed;
        try { parsed = JSON.parse(a); } catch { fail(`messages.${i}.tool_calls.${j}: tool_use.input: Input should be a valid dictionary`); }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) fail(`messages.${i}.tool_calls.${j}: tool_use.input: Input should be a valid dictionary`);
        if (!tc.id || !tc.function?.name) fail(`messages.${i}.tool_calls.${j}: tool call needs an id and a name`);
        if (open.has(tc.id)) fail(`messages.${i}.tool_calls.${j}: duplicate tool call id ${tc.id}`);
        open.add(tc.id);
      }
    }
    if (m.role === 'tool') {
      if (!open.has(m.tool_call_id)) fail(`messages.${i}: tool result ${m.tool_call_id} answers no open tool call`);
      open.delete(m.tool_call_id);
    }
  });
  if (open.size) fail(`tool calls ${[...open].join(', ')} have no tool result`);
}

// Builders for model replies in @forge/llm's shape. Forge returns tool-call arguments as a JSON string.
export const say = (text, usage = { input_tokens: 100, output_tokens: 20 }) => ({ choices: [{ finish_reason: 'end_turn', message: { role: 'assistant', content: text } }], usage });
export const callTools = (...calls) => ({
  choices: [{
    finish_reason: 'tool_use',
    message: { role: 'assistant', content: '', tool_calls: calls.map(([name, args], index) => ({ id: `toolu_${index}_${name}`, type: 'function', index, function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })) },
  }],
  usage: { input_tokens: 100, output_tokens: 20 },
});
