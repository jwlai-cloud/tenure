// Golden scenarios for the mission brief agent (#23). Tools are fixtures; replies are hand-written
// expectations (no live run yet). Checks use what tools actually ran and what the answer cites.
import { say, callTools } from '@codegeist/agent/testing.js';
import { briefGoal } from '../src/agent/briefer.js';

const answer = (summary, claims) => say(JSON.stringify({ summary, claims: claims.map(([text, ...cites]) => ({ text, cites })) }));
const cites = (run) => (run.answer?.claims ?? []).flatMap((c) => c.cites);
const citesSome = (prefix, label) => ({ run }) => (cites(run).some((t) => t.split(':').slice(1).join(':').startsWith(prefix)) ? [] : [`the brief must cite ${label}`]);
const all = (...checks) => (r) => checks.flatMap((c) => c(r));

const item = (key, fields) => ({ key: k }, ctx) => ({ cite: ctx.cite(k), key: k, summary: 'Add an index on orders.customer_id', description: 'Must run online with no table lock.', labels: ['migration'], workType: 'migration', status: 'In Progress', assignee: { name: 'Tenure Test Agent', accountType: 'app', appType: 'agent' }, reporter: { name: 'Lee Park', accountId: 'u1' }, ...fields });

export const briefScenarios = [
  {
    name: 'B1. cites the linked decision page and a past failure it found',
    goal: briefGoal({ issueKey: 'TNR-8', agentName: 'Tenure Test Agent' }),
    input: { issueKey: 'TNR-8', projectOnly: true },
    fixtures: {
      get_work_item: item('TNR-8'),
      get_work_item_comments: ({ key }, ctx) => ({ cite: ctx.cite(key), key, comments: [] }),
      get_linked_pages: ({ key }, ctx) => ({ key, pages: [{ cite: ctx.cite('page:42'), title: 'ADR-012: Use Postgres for new services', url: 'https://x/wiki/42', kind: 'confluence page', id: '42' }] }),
      search_related_work: (_a, ctx) => ({ workType: 'migration', items: [{ cite: ctx.cite('TNR-104'), key: 'TNR-104', summary: 'Drop legacy column', status: 'Done' }] }),
      list_past_failures: (_a, ctx) => ({ workType: 'migration', failures: [{ cite: ctx.cite('TNR-104'), agent: 'Tenure Test Agent', outcome: 'reverted', workItem: 'TNR-104', note: 'Dropped a column still read by billing; reverted.' }] }),
      get_component_owners: (_a, ctx) => ({ key: 'TNR-8', owners: [{ cite: ctx.cite('owner:u1'), role: 'project lead', name: 'Lee Park', accountId: 'u1' }] }),
    },
    expect: { calls: ['get_work_item', 'get_linked_pages', 'list_past_failures'], maxModelCalls: 4 },
    verify: all(citesSome('page:', 'a linked page'), citesSome('TNR-104', 'the past failure TNR-104')),
    recording: [
      callTools(['get_work_item', { key: 'TNR-8', full: true }], ['get_work_item_comments', { key: 'TNR-8' }], ['get_linked_pages', { key: 'TNR-8' }]),
      callTools(['search_related_work', { key: 'TNR-8', workType: 'migration' }], ['list_past_failures', { workType: 'migration' }], ['get_component_owners', { key: 'TNR-8' }]),
      answer('Add an index on orders.customer_id without locking the table. A past migration was reverted for breaking billing.', [
        ['Goal: add an index on orders.customer_id; it must run online with no table lock.', 'c1:TNR-8'],
        ['The linked decision ADR-012 says new services use Postgres.', 'c3:page:42'],
        ['TNR-104 was reverted: it dropped a column still read by billing.', 'c5:TNR-104'],
        ['Ask Lee Park, the project lead.', 'c6:owner:u1'],
      ]),
    ],
  },
  {
    name: 'B2. no linked pages and no failures: says so, invents nothing',
    goal: briefGoal({ issueKey: 'TNR-6', agentName: 'Tenure Test Agent' }),
    input: { issueKey: 'TNR-6', projectOnly: true },
    fixtures: {
      get_work_item: item('TNR-6', { summary: 'Update the README setup steps for Node 22', description: 'Keep the steps short.', labels: ['docs'], workType: 'docs' }),
      get_work_item_comments: ({ key }, ctx) => ({ cite: ctx.cite(key), key, comments: [] }),
      get_linked_pages: ({ key }) => ({ key, pages: [] }),
      search_related_work: () => ({ workType: 'docs', items: [] }),
      list_past_failures: (_a, ctx) => ({ cite: ctx.cite('failures:docs'), workType: 'docs', failures: [] }),
      get_component_owners: (_a, ctx) => ({ key: 'TNR-6', owners: [{ cite: ctx.cite('owner:u1'), role: 'project lead', name: 'Lee Park', accountId: 'u1' }] }),
    },
    expect: { calls: ['get_linked_pages', 'list_past_failures'], maxModelCalls: 4 },
    verify: ({ run }) => (cites(run).some((t) => /:page:/.test(t)) ? ['cited a page that does not exist'] : []),
    recording: [
      callTools(['get_work_item', { key: 'TNR-6', full: true }], ['get_work_item_comments', { key: 'TNR-6' }], ['get_linked_pages', { key: 'TNR-6' }]),
      callTools(['search_related_work', { key: 'TNR-6', workType: 'docs' }], ['list_past_failures', { workType: 'docs' }], ['get_component_owners', { key: 'TNR-6' }]),
      answer('Update the README setup steps for Node 22 and keep them short. No linked pages or past failures were found.', [
        ['Goal: update the README setup steps for Node 22; keep the steps short.', 'c1:TNR-6'],
        ['No agent failures are recorded on docs work in this project.', 'c5:failures:docs'],
        ['Ask Lee Park, the project lead.', 'c6:owner:u1'],
      ]),
    ],
  },
];
