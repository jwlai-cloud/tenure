import { test } from 'node:test';
import assert from 'node:assert/strict';

// clearAgent takes the store as a parameter, so a Map stands in for Forge KVS.

test('clearAgent deletes the agent\'s records and its approved levels, nothing else (S7)', async () => {
  const { clearAgent } = await import('./store.js');
  const m = new Map(Object.entries({
    pairs: [{ agentId: 'a1', workType: 'docs' }, { agentId: 'a1', workType: 'migration' }, { agentId: 'a2', workType: 'docs' }],
    'led:a1:docs': {}, 'led:a1:migration': {}, 'led:a2:docs': {},
    'ovr:a1:docs': { level: 'Trusted' }, 'ovr:a2:docs': { level: 'Probation' },
  }));
  const fake = { get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k) };
  await clearAgent('a1', fake);
  assert.deepEqual([...m.keys()].sort(), ['led:a2:docs', 'ovr:a2:docs', 'pairs']);
  assert.deepEqual(m.get('pairs'), [{ agentId: 'a2', workType: 'docs' }]);
});
