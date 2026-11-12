// Bitbucket webhook logic for PR signals (issue #22; same design as Provenance ADR 0006).
// Pure functions, tested under node --test.
// Payload field names come from Bitbucket's event-payload docs as remembered; the receiver logs the
// event key and top-level fields of every delivery, so the first real one confirms them.
import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

const ALGORITHMS = { sha256: 'sha256', sha512: 'sha512' };

// -> true only for a well-formed signature that matches. Constant-time compare.
export function verifySignature(secret, rawBody, header) {
  if (!secret || typeof rawBody !== 'string') return false;
  const m = String(header ?? '').match(/^([a-z0-9]+)=([0-9a-f]+)$/i);
  if (!m || !ALGORITHMS[m[1].toLowerCase()]) return false;
  const expected = createHmac(ALGORITHMS[m[1].toLowerCase()], secret).update(rawBody, 'utf8').digest();
  const given = Buffer.from(m[2], 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
// Forge may hand the body over without its trailing newline (Provenance saw this on the dev site).
export const verifyDelivery = (secret, body, header) => verifySignature(secret, body, header) || verifySignature(secret, `${body}\n`, header);

// Forge web trigger headers: lowercase keys, array values.
export const header = (headers, name) => [].concat(headers?.[name.toLowerCase()] ?? [])[0];
export const sha = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');
const REPO = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
export const isRepoName = (s) => REPO.test(String(s ?? ''));

// Read before the signature check only to pick that repo's secret.
export function claimedRepo(rawBody) {
  try {
    const name = JSON.parse(rawBody)?.repository?.full_name;
    return isRepoName(name) ? name : null;
  } catch {
    return null;
  }
}

// The work item a PR is about: the first Jira key in the source branch, else in the title.
const KEY = /\b([A-Z][A-Z0-9_]+-\d+)\b/;
export function issueKeyOf(pr) {
  return String(pr?.source?.branch?.name ?? '').toUpperCase().match(KEY)?.[1] ?? String(pr?.title ?? '').match(KEY)?.[1] ?? null;
}

// The event key header is not signed, so the body must agree with it.
export function consistent(eventKey, p) {
  const pr = p?.pullrequest;
  if (eventKey === 'pullrequest:fulfilled') return pr?.state === 'MERGED' && Number.isFinite(pr?.id);
  if (eventKey === 'pullrequest:changes_request_created') return Number.isFinite(pr?.id) && pr?.state === 'OPEN' && !!p?.changes_request?.user;
  if (eventKey === 'repo:push') return Array.isArray(p?.push?.changes);
  if (eventKey === 'repo:commit_status_updated' || eventKey === 'repo:commit_status_created') return !!p?.commit_status?.state && !!p?.commit_status?.commit?.hash;
  return false;
}
export const EVENTS = ['pullrequest:fulfilled', 'pullrequest:changes_request_created', 'repo:push', 'repo:commit_status_updated', 'repo:commit_status_created'];

// Only what the jobs read: keeps queue messages small.
export function slim(eventKey, p) {
  const repo = p?.repository?.full_name;
  if (eventKey.startsWith('pullrequest:')) {
    const pr = p.pullrequest;
    const u = p.changes_request?.user;
    return { repo, pr: { id: pr.id, title: String(pr.title ?? '').slice(0, 300), branch: pr.source?.branch?.name ?? null, destination: pr.destination?.branch?.name ?? null, author: pr.author?.display_name ?? null, mergeCommit: pr.merge_commit?.hash ?? null, url: pr.links?.html?.href ?? null }, by: u ? { name: u.display_name ?? null, id: u.account_id ?? u.uuid ?? null } : null };
  }
  if (eventKey === 'repo:push') {
    return { repo, commits: (p.push.changes ?? []).filter((c) => c?.new?.type === 'branch').flatMap((c) => (c.commits ?? []).map((k) => ({ branch: String(c.new.name), hash: k.hash, message: String(k.message ?? '').slice(0, 500) }))).slice(0, 50) };
  }
  return { repo, status: { state: p.commit_status.state, hash: p.commit_status.commit.hash, name: String(p.commit_status.name ?? '').slice(0, 100) } };
}

// A revert commit names the PR it undoes. Bitbucket's revert button writes
// 'Revert "Merged in <branch> (pull request #N)"'. -> PR number or null
// Only that exact form counts: it names the merged branch and the PR number, both checked against
// Tenure's record of the merge (see revertsMerge).
export function revertedPr(message) {
  const m = String(message ?? '').match(/^Revert "Merged in (\S+) \(pull request #(\d+)\)"/);
  return m ? { branch: m[1], id: Number(m[2]) } : null;
}

// A revert counts only for a PR Tenure saw merged, pushed to the branch it was merged into, and
// naming the same source branch. ponytail: anyone who can push that branch can still write such a
// commit; Bitbucket's push event doesn't say who reverted. Stated in ADR 0011.
export const revertsMerge = (commit, parsed, rec) =>
  !!(parsed && rec?.mergeCommit && rec.destination && commit.branch === rec.destination && parsed.branch === rec.branch);

/**
 * The rule for each event. `pr` is Tenure's stored record of the PR:
 * { issueKey, agentId, changesRequested, mergeCommit, signals: [] }.
 * -> { type, note } for a signal to record, or null.
 */
export function signalFor(eventKey, data, pr) {
  if (!pr?.agentId) return null; // the work item was not assigned to an AI agent
  if (eventKey === 'pullrequest:changes_request_created') return { type: 'changes_requested', note: `Changes requested on PR #${data.pr.id}${data.by?.name ? ` by ${data.by.name}` : ''}` };
  if (eventKey === 'pullrequest:fulfilled') return pr.changesRequested ? null : { type: 'merged_clean', note: `PR #${data.pr.id} merged with no changes requested` };
  if (eventKey === 'revert') return { type: 'reverted', note: `PR #${data.prId} was reverted` };
  if (eventKey.startsWith('repo:commit_status') && data.status.state === 'FAILED' && pr.mergeCommit === data.status.hash) return { type: 'build_failed', note: `Build "${data.status.name}" failed on the merge of PR #${pr.id}` };
  return null;
}
