import { test } from 'node:test';
import assert from 'node:assert/strict';

// clearAgent takes the store as a parameter, so a Map stands in for Forge KVS.

test('clearAgent deletes the agent\'s records and every approved level, even on a work type with no signals; nothing else (S7)', async () => {
  const { clearAgent } = await import('./store.js');
  const m = new Map(Object.entries({
    pairs: [{ agentId: 'a1', workType: 'docs' }, { agentId: 'a1', workType: 'migration' }, { agentId: 'a2', workType: 'docs' }],
    'led:a1:docs': {}, 'led:a1:migration': {}, 'led:a2:docs': {},
    'ovr:a1:docs': { level: 'Trusted' }, 'ovr:a1:tests': { level: 'Trusted' }, 'ovr:a2:docs': { level: 'Probation' }, 'ovr:a10:docs': { level: 'Trusted' },
  }));
  const fake = {
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    // Minimal KVS query: beginsWith on the key, one result per page so paging is exercised.
    query() {
      let prefix = '';
      let after = 0;
      const q = {
        where: (_f, cond) => ((prefix = cond.values?.[0] ?? cond.value ?? ''), q),
        limit: () => q,
        cursor: (c) => ((after = Number(c)), q),
        getMany: async () => {
          const keys = [...m.keys()].filter((k) => k.startsWith(prefix)).sort();
          const results = keys.slice(0, 1).map((key) => ({ key, value: m.get(key) }));
          return { results, nextCursor: keys.length > 1 ? String(after + 1) : undefined };
        },
      };
      return q;
    },
  };
  await clearAgent('a1', fake);
  assert.deepEqual([...m.keys()].sort(), ['led:a2:docs', 'ovr:a10:docs', 'ovr:a2:docs', 'pairs']); // incl. the orphan ovr:a1:tests; a10 untouched
  assert.deepEqual(m.get('pairs'), [{ agentId: 'a2', workType: 'docs' }]);
});
