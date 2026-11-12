import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyDelivery, issueKeyOf, consistent, revertedPr, revertsMerge, signalFor, slim, claimedRepo } from './bitbucket.js';

const sign = (secret, body) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

test('signature: right secret passes; wrong secret, no secret, bad header fail; trailing newline tolerated', () => {
  const body = '{"a":1}';
  assert.equal(verifyDelivery('s3cret', body, sign('s3cret', body)), true);
  assert.equal(verifyDelivery('s3cret', body, sign('s3cret', `${body}\n`)), true);
  assert.equal(verifyDelivery('other', body, sign('s3cret', body)), false);
  assert.equal(verifyDelivery(null, body, sign('s3cret', body)), false);
  assert.equal(verifyDelivery('s3cret', body, 'sha256=zz'), false);
  assert.equal(verifyDelivery('s3cret', body, 'md5=abcd'), false);
});

test('work item from branch, then title', () => {
  assert.equal(issueKeyOf({ source: { branch: { name: 'TNR-8-add-index' } }, title: 'x' }), 'TNR-8');
  assert.equal(issueKeyOf({ source: { branch: { name: 'feature/x' } }, title: 'Fix TNR-12: docs' }), 'TNR-12');
  assert.equal(issueKeyOf({ source: { branch: { name: 'main' } }, title: 'no key' }), null);
});

test('body must agree with the unsigned event key', () => {
  assert.equal(consistent('pullrequest:fulfilled', { pullrequest: { id: 3, state: 'MERGED' } }), true);
  assert.equal(consistent('pullrequest:fulfilled', { pullrequest: { id: 3, state: 'OPEN' } }), false);
  assert.equal(consistent('pullrequest:changes_request_created', { pullrequest: { id: 3 } }), false);
  assert.equal(consistent('pullrequest:changes_request_created', { pullrequest: { id: 3, state: 'MERGED' }, changes_request: { user: {} } }), false);
  assert.equal(consistent('pullrequest:approved', { pullrequest: { id: 3, state: 'OPEN' } }), false);
});

test('a revert counts only in the exact Bitbucket form, on the merge destination, for a merged PR with that branch', () => {
  const msg = 'Revert "Merged in TNR-8-add-index (pull request #3)"';
  assert.deepEqual(revertedPr(msg), { branch: 'TNR-8-add-index', id: 3 });
  assert.equal(revertedPr('Revert something pull request #3'), null);
  assert.equal(revertedPr('Merged in TNR-8-add-index (pull request #3)'), null);
  const rec = { branch: 'TNR-8-add-index', destination: 'main', mergeCommit: 'abc' };
  const parsed = revertedPr(msg);
  assert.equal(revertsMerge({ branch: 'main' }, parsed, rec), true);
  assert.equal(revertsMerge({ branch: 'feature/x' }, parsed, rec), false);
  assert.equal(revertsMerge({ branch: 'main' }, parsed, { ...rec, mergeCommit: null }), false);
  assert.equal(revertsMerge({ branch: 'main' }, { ...parsed, branch: 'other' }, rec), false);
});

test('rules: merged clean, changes requested, revert, failed build on the merge commit only', () => {
  const pr = { id: 3, agentId: 'a1', changesRequested: false, mergeCommit: 'abc123' };
  assert.equal(signalFor('pullrequest:fulfilled', { pr: { id: 3 } }, pr).type, 'merged_clean');
  assert.equal(signalFor('pullrequest:fulfilled', { pr: { id: 3 } }, { ...pr, changesRequested: true }), null);
  assert.equal(signalFor('pullrequest:changes_request_created', { pr: { id: 3 }, by: { name: 'Lee', id: 'u1' } }, pr).type, 'changes_requested');
  assert.equal(signalFor('revert', { prId: 3 }, pr).type, 'reverted');
  assert.equal(signalFor('repo:commit_status_updated', { status: { state: 'FAILED', hash: 'abc123', name: 'ci' } }, pr).type, 'build_failed');
  assert.equal(signalFor('repo:commit_status_updated', { status: { state: 'FAILED', hash: 'other', name: 'ci' } }, pr), null);
  assert.equal(signalFor('pullrequest:fulfilled', { pr: { id: 3 } }, { ...pr, agentId: null }), null);
});

test('slim keeps only what jobs read; claimedRepo validates', () => {
  const s = slim('pullrequest:fulfilled', { repository: { full_name: 'one-atlas-vzzq/pump-firmware' }, pullrequest: { id: 3, title: 'T', source: { branch: { name: 'TNR-8-x' } }, merge_commit: { hash: 'abc' }, links: { html: { href: 'https://b/3' } }, author: { secret: 1 } } });
  assert.deepEqual(s.pr, { id: 3, title: 'T', branch: 'TNR-8-x', destination: null, author: null, mergeCommit: 'abc', url: 'https://b/3' });
  assert.equal(claimedRepo('{"repository":{"full_name":"a/b"}}'), 'a/b');
  assert.equal(claimedRepo('{"repository":{"full_name":"a b"}}'), null);
});
