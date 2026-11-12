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

// On Forge a FAIL_IF_EXISTS clash is code KEY_CONFLICT, HTTP 409 (checked 2026-11-12).
// Any KVS API error on a slot write counts as "taken", except 5xx and errors with no HTTP response
// (network). A wrong guess then ends at "daily cap reached", never at a thrown error.
export const isTaken = (e) => {
  const status = e?.responseDetails?.status;
  return typeof status === 'number' ? status < 500 : /EXIST|CONFLICT/i.test(String(e?.code ?? ''));
};

/**
 * claimDailySlot(store, { cap }) -> true if this call may go ahead.
 * One per-install budget shared by every model call (this wrapper and @codegeist/agent).
 * Each call claims a numbered slot key with keyPolicy FAIL_IF_EXISTS, so concurrent calls
 * can never pass the cap. The hint key only skips slots already taken.
 */
export async function claimDailySlot(store, { cap, now = () => new Date(), prefix = 'llm:cap' }) {
  const day = now().toISOString().slice(0, 10);
  const ttl = { value: 2, unit: 'DAYS' };
  // ponytail: linear probe from the hint. Fine for caps in the hundreds; a burst of N callers costs O(N) probes.
  for (let n = (await store.get(`${prefix}:${day}`)) ?? 0; n < cap; n++) {
    try {
      await store.set(`${prefix}:${day}:${n}`, 1, { keyPolicy: 'FAIL_IF_EXISTS', ttl });
    } catch (e) {
      if (isTaken(e)) continue;
      throw e;
    }
    await store.set(`${prefix}:${day}`, n + 1, { ttl });
    return true;
  }
  await store.set(`${prefix}:${day}`, cap, { ttl }); // repair a hint a slow caller set too low
  return false;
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

    const slot = await claimDailySlot(store, { cap: dailyCap, now }).catch((e) => e);
    if (slot !== true) return { value: fallback(), source: 'fallback', reason: slot === false ? 'daily cap reached' : `storage error: ${slot?.message ?? slot}` };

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
