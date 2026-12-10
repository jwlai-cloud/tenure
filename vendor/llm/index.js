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
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    // JSON.parse's own message quotes the text it failed on: model output, which may echo work item or page text.
    throw new Error('model output is not valid JSON');
  }
}

/**
 * A fallback reason that is safe to log (Marketplace security requirement 6: no personal data in logs).
 * Model output, validation messages and API response bodies can echo work item or page text, names or
 * account IDs, so only a fixed category leaves the wrapper: timeout, bad JSON, failed validation, token limit,
 * or the API's HTTP status.
 */
export function safeReason(e, { validating = false } = {}) {
  const msg = String(e?.message ?? '');
  const body = String(e?.context?.responseText ?? '');
  if (/limit of \d+ tokens|token usage limit/i.test(`${msg} ${body}`)) return 'model token limit reached';
  if (/^model call timed out after \d+ ms$/.test(msg)) return msg;
  if (msg === 'model output is not valid JSON' || msg === 'no JSON object in model output') return msg;
  if (validating) return 'model output failed validation';
  const status = e?.context?.status ?? e?.status ?? e?.statusCode;
  return Number.isInteger(status) ? `model call failed (HTTP ${status})` : 'model call failed';
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`model call timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// On Forge a FAIL_IF_EXISTS clash is code KEY_CONFLICT, HTTP 409 (checked 2026-11-12).
// Anything else (400, 401, 5xx, network) is a real fault and is rethrown.
export const isTaken = (e) => e?.code === 'KEY_CONFLICT' || e?.responseDetails?.status === 409 || /EXIST|CONFLICT/i.test(String(e?.code ?? ''));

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
    if (slot !== true) return { value: fallback(), source: 'fallback', reason: slot === false ? 'daily cap reached' : 'storage error' };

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
      const parsed = parseJson(text);
      let value;
      try {
        value = validate(parsed);
      } catch (e) {
        return { value: fallback(), source: 'fallback', reason: safeReason(e, { validating: true }) };
      }
      await store.set(cacheKey, value);
      return { value, source: 'model' };
    } catch (e) {
      return { value: fallback(), source: 'fallback', reason: safeReason(e) };
    }
  };
}
