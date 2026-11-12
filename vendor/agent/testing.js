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
    requests.push(structuredClone(req));
    if (!queue.length) throw new Error('scriptedChat: no more replies');
    const r = queue.shift();
    return typeof r === 'function' ? r(req) : r;
  };
  return Object.assign(chat, { requests, remaining: () => queue.length });
}

// Builders for model replies in @forge/llm's shape.
export const say = (text, usage = { input_tokens: 100, output_tokens: 20 }) => ({ choices: [{ finish_reason: 'end_turn', message: { role: 'assistant', content: text } }], usage });
export const callTools = (...calls) => ({
  choices: [{
    finish_reason: 'tool_use',
    message: { role: 'assistant', content: '', tool_calls: calls.map(([name, args], index) => ({ id: `toolu_${index}_${name}`, type: 'function', index, function: { name, arguments: args } })) },
  }],
  usage: { input_tokens: 100, output_tokens: 20 },
});
