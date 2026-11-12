// Bitbucket webhook receiver for PR signals (issue #22; Provenance ADR 0006 design, Tenure ADR 0011).
// Inbound only: Bitbucket posts signed events to a static web trigger; nothing calls out of Atlassian.
import { webTrigger } from '@forge/api';
import { kvs } from '@forge/kvs';
import { Queue, InvocationError, InvocationErrorCode } from '@forge/events';
import { randomBytes } from 'node:crypto';
import { asApp, asUser, route, jira } from './atlassian.js';
import { addSignal } from './store.js';
import { getIssueWithAgent } from './tenure.js';
import { workTypeOf } from './lib/score.js';
import { verifyDelivery, header, sha, isRepoName, claimedRepo, consistent, EVENTS, slim, issueKeyOf, revertedPr, revertsMerge, signalFor } from './lib/bitbucket.js';

export const HOOK_KEY = 'tenure-bitbucket-hook';
const queue = new Queue({ key: 'tenure-jobs' });
// One job at a time: jobs read, change and write the same PR records.
const serial = { concurrency: { key: 'bitbucket', limit: 1 } };
const reply = (outputKey) => ({ outputKey }); // static web trigger: pick one of the manifest outputs

// Storage keys are hashes: repo names contain characters Forge storage keys don't allow.
const secretKey = (repo) => `bbs:${sha(repo)}`;
const repoKey = (repo) => `bbr:${sha(repo)}`;
const prKey = (repo, id) => `bbp:${sha(repo).slice(0, 40)}:${id}`;
const mergeKey = (repo, hash) => `bbm:${sha(`${repo}\n${hash}`).slice(0, 48)}`;

// ---------- Web trigger: check, log, queue ----------

export async function onBitbucket(request) {
  try {
    if (request.method !== 'POST' || typeof request.body !== 'string') return reply('bad-request');
    const repo = claimedRepo(request.body);
    const secret = repo && (await kvs.getSecret(secretKey(repo)));
    if (!verifyDelivery(secret, request.body, header(request.headers, 'x-hub-signature'))) {
      console.warn(`bitbucket refused: repo=${repo ?? 'none'} secret=${secret ? 'set' : 'missing'} signature=${header(request.headers, 'x-hub-signature') ? 'present' : 'missing'}`);
      return reply('unauthorized');
    }
    const payload = JSON.parse(request.body);
    const eventKey = header(request.headers, 'x-event-key') ?? '';
    // Field names only, so the first real delivery confirms the fields we rely on.
    console.log(`bitbucket ${eventKey} fields=${Object.keys(payload).join(',')} pr=${Object.keys(payload.pullrequest ?? {}).join(',')}`);
    if (!EVENTS.includes(eventKey) || !consistent(eventKey, payload)) return reply('ignored');
    // The same signed delivery is handled once. The body is hashed without a trailing newline, since
    // the signature accepts both forms. Signals also carry IDs, so a replay after the TTL adds nothing.
    const seen = `bbd:${sha(`${eventKey}\n${request.body.replace(/\n$/, '')}`)}`;
    try {
      await kvs.set(seen, 1, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
    } catch {
      return reply('ignored');
    }
    try {
      await queue.push({ body: { type: 'bitbucket', eventKey, data: slim(eventKey, payload), receivedAt: new Date().toISOString() }, ...serial });
    } catch (e) {
      await kvs.delete(seen).catch(() => {}); // Bitbucket retries a 500; let that retry through
      throw e;
    }
    return reply('queued');
  } catch (e) {
    console.error(`bitbucket webhook failed: ${e.message}`);
    return reply('error');
  }
}

// ---------- Queue job ----------

// The PR record: which work item and agent a PR belongs to, created the first time the PR is seen.
// Only work items in projects an admin connected to the repo count.
async function prRecord(repo, pr) {
  const key = prKey(repo, pr.id);
  const stored = await kvs.get(key);
  if (stored?.agentId) return { key, rec: stored };
  const setup = await kvs.get(repoKey(repo));
  const issueKey = issueKeyOf({ source: { branch: { name: pr.branch } }, title: pr.title });
  if (!issueKey || !(setup?.projectKeys ?? []).includes(issueKey.split('-')[0])) return { key, rec: null };
  const issue = await getIssueWithAgent(asApp(), issueKey); // throws on a Jira error, so the job retries
  if (!issue.assignee?.isAgent) return { key, rec: null }; // not an AI agent's work: nothing stored, checked again next event
  // ponytail: credited to the work item's AI assignee, not checked against the PR author, because
  // Bitbucket shows a person as the author of an agent-opened PR. Stated in ADR 0011.
  const rec = {
    id: pr.id,
    issueKey,
    url: pr.url,
    agentId: issue.assignee.accountId,
    agentName: issue.assignee.name,
    workType: workTypeOf(issue),
    branch: pr.branch,
    destination: pr.destination,
    author: pr.author,
    changesRequested: false,
    mergeCommit: null,
  };
  return { key, rec };
}

async function record(repo, eventKey, data, rec, receivedAt) {
  const s = signalFor(eventKey, data, rec);
  if (!s) return;
  // One signal per PR and event type (changes requested once per reviewer).
  const reviewer = eventKey === 'pullrequest:changes_request_created' ? `:${data.by?.id ?? data.by?.name ?? 'unknown'}` : '';
  const id = `bb:${sha(repo).slice(0, 12)}:${rec.id}:${s.type}${reviewer}`;
  await addSignal({ agentId: rec.agentId, agentName: rec.agentName, workType: rec.workType, type: s.type, issueKey: rec.issueKey, note: s.note, id, at: receivedAt });
  console.log(`bitbucket signal ${s.type} for ${rec.agentName} on ${rec.issueKey} (PR #${rec.id})`);
}

const KEEP = { ttl: { value: 180, unit: 'DAYS' } }; // PR records expire; signals already hold the outcome

// Queue consumer. A Jira or storage error asks the queue to retry instead of losing the event.
export async function handleBitbucket(body) {
  try {
    await handle(body);
  } catch (e) {
    console.error(`bitbucket job failed, retrying: ${e.message}`);
    return new InvocationError({ retryAfter: 60, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
  }
}

async function handle({ eventKey, data, receivedAt }) {
  const { repo } = data;
  await kvs.set(`bbl:${sha(repo)}`, { eventKey, at: receivedAt });
  if (eventKey.startsWith('pullrequest:')) {
    const { key, rec } = await prRecord(repo, data.pr);
    if (!rec) return console.log(`bitbucket PR #${data.pr.id}: names no work item in a connected project`);
    await record(repo, eventKey, data, rec, receivedAt);
    if (eventKey === 'pullrequest:changes_request_created') rec.changesRequested = true;
    if (eventKey === 'pullrequest:fulfilled' && data.pr.mergeCommit) {
      rec.mergeCommit = data.pr.mergeCommit;
      await kvs.set(mergeKey(repo, data.pr.mergeCommit), rec.id, KEEP);
    }
    await kvs.set(key, rec, KEEP);
    return;
  }
  if (eventKey === 'repo:push') {
    for (const c of data.commits) {
      const parsed = revertedPr(c.message);
      const rec = parsed && (await kvs.get(prKey(repo, parsed.id)));
      if (revertsMerge(c, parsed, rec)) await record(repo, 'revert', { prId: parsed.id }, rec, receivedAt);
    }
    return;
  }
  // Commit status: only a failed build on a merge commit Tenure saw counts.
  const prId = await kvs.get(mergeKey(repo, data.status.hash));
  const rec = prId && (await kvs.get(prKey(repo, prId)));
  if (rec) await record(repo, eventKey, data, rec, receivedAt);
}

// ---------- Setup (Jira admins only: the secret is shown) ----------

export async function bitbucketSetup({ projectKey, repo, rotate }) {
  const perms = await jira(asUser(), route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  if (!perms?.permissions?.ADMINISTER?.havePermission) throw new Error('Only Jira admins can connect a Bitbucket repository.');
  const name = String(repo ?? '').trim();
  if (!isRepoName(name)) throw new Error('Give the repository as workspace/repository, for example acme/pump-firmware.');
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(String(projectKey))) throw new Error('Give a Jira project key, for example TNR.');
  await jira(asUser(), route`/rest/api/3/project/${projectKey}`); // must exist and be visible to this admin
  if (rotate || !(await kvs.getSecret(secretKey(name)))) await kvs.setSecret(secretKey(name), randomBytes(24).toString('hex'));
  const old = (await kvs.get(repoKey(name))) ?? { repo: name, projectKeys: [] };
  await kvs.set(repoKey(name), { repo: name, projectKeys: [...new Set([...old.projectKeys, projectKey])] });
  return {
    repo: name,
    projectKeys: [...new Set([...old.projectKeys, projectKey])],
    url: await webTrigger.getUrl(HOOK_KEY),
    secret: await kvs.getSecret(secretKey(name)),
    lastEvent: (await kvs.get(`bbl:${sha(name)}`)) ?? null,
  };
}
