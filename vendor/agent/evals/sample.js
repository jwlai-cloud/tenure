// Sample golden scenario: triage a work item, propose a comment, approve it, answer with citations.
// Apps copy this shape into their own evals folder.
import { say, callTools } from '../testing.js';

export const sampleAgent = {
  name: 'sample-triage',
  system: 'You triage Jira work items. Read before you write.',
  tools: [
    {
      name: 'get_issue', description: 'Read one work item.', effect: 'read',
      schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false },
      run: async () => { throw new Error('replaced by fixtures in evals'); },
    },
    {
      name: 'add_comment', description: 'Add a comment to a work item.', effect: 'write',
      schema: { type: 'object', properties: { key: { type: 'string' }, body: { type: 'string' } }, required: ['key', 'body'], additionalProperties: false },
      run: async () => { throw new Error('replaced by fixtures in evals'); },
    },
  ],
};

export const scenarios = [
  {
    name: 'duplicate gets a comment, answer cites the item',
    goal: 'Triage DEMO-7. If it duplicates DEMO-3, say so in a comment.',
    fixtures: {
      get_issue: ({ key }, ctx) => ({
        cite: ctx.cite(key),
        key,
        summary: key === 'DEMO-7' ? 'Login button does nothing on Safari' : 'Safari login broken',
        status: 'Open',
      }),
      add_comment: ({ key, body }, ctx) => ({ cite: ctx.cite(key), commentId: '10001', readBack: body }),
    },
    expect: { status: 'done', calls: ['get_issue', 'add_comment'], cites: ['DEMO-7', 'DEMO-3'], answerIncludes: ['duplicate'], maxModelCalls: 6 },
    recording: [
      callTools(['get_issue', { key: 'DEMO-7' }], ['get_issue', { key: 'DEMO-3' }]),
      callTools(['add_comment', { key: 'DEMO-7', body: 'Duplicate of DEMO-3 (same Safari login failure).' }]),
      say(JSON.stringify({
        summary: 'DEMO-7 duplicates DEMO-3; I commented on DEMO-7.',
        claims: [
          { text: 'DEMO-7 duplicates DEMO-3: both report the Safari login failure.', cites: ['c1:DEMO-7', 'c2:DEMO-3'] },
          { text: 'A comment on DEMO-7 says it duplicates DEMO-3.', cites: ['c3:DEMO-7'] },
          { text: 'It has happened for months.', cites: [] },
        ],
      })),
    ],
  },
];
