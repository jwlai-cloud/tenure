// Thin wrapper around @forge/llm (shared ADRs 0002 and 0004).
// The caller passes in `chat` (from @forge/llm) and `store` (@forge/kvs), so this
// file has no Forge imports and runs under plain `node --test`.
import { createHash } from 'node:crypto';

export const MODELS = {
  default: 'claude-sonnet-5', // every call
  long: 'claude-opus-5', // long output a judge reads
};

export const hash = (s) => createHash('sha256').update(String(s)).digest('hex');

// Model output is untrusted text. Take the outermost {...} and parse it.
export function parseJson(text) {
  const s = String(text ?? '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('no JSON object in model output');
  return JSON.parse(s.slice(a, b + 1));
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`model call timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * createLlm({ chat, store, dailyCap }) -> callJson(options)
 *
 * callJson always resolves to { value, source, reason? } where source is
 * 'model', 'cache' or 'fallback'. It never throws for model problems.
 *
 * - validate(obj): returns the cleaned value or throws. Runs on model output and on cache hits.
 * - fallback(): deterministic value used on cap, timeout, bad JSON or failed validation.
 */
export function createLlm({ chat, store, dailyCap = 200, now = () => new Date() }) {
  return async function callJson({
    model = MODELS.default,
    system,
    user,
    validate,
    fallback,
    timeoutMs = 50_000,
    maxTokens = 4000,
  }) {
    const cacheKey = `llm:cache:${hash(JSON.stringify([model, system, user]))}`;
    const cached = await store.get(cacheKey);
    if (cached !== undefined && cached !== null) {
      try {
        return { value: validate(cached), source: 'cache' };
      } catch {
        // stale cache shape: fall through to a fresh call
      }
    }

    const capKey = `llm:cap:${now().toISOString().slice(0, 10)}`;
    const used = (await store.get(capKey)) ?? 0;
    if (used >= dailyCap) return { value: fallback(), source: 'fallback', reason: 'daily cap reached' };
    // ponytail: read-then-write counter, can overshoot the cap under concurrent calls.
    // Use a kvs transaction if the cap ever needs to be exact.
    await store.set(capKey, used + 1);

    try {
      // No temperature/top_p: claude-sonnet-5 and claude-opus-5 reject them on Forge.
      const res = await withTimeout(
        chat({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_completion_tokens: maxTokens,
        }),
        timeoutMs,
      );
      const content = res?.choices?.[0]?.message?.content;
      const text = typeof content === 'string' ? content : (content ?? []).map((p) => p?.text ?? '').join('');
      const value = validate(parseJson(text));
      await store.set(cacheKey, value);
      return { value, source: 'model' };
    } catch (e) {
      return { value: fallback(), source: 'fallback', reason: String(e?.context?.responseText ?? e?.message ?? e) };
    }
  };
}
