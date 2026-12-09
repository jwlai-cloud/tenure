// Jira REST calls. Product APIs only: no outside fetch (shared ADR 0003).
import api, { route } from '@forge/api';

export { route };
export const asApp = () => api.asApp();
export const asUser = () => api.asUser();

export async function jira(client, path, options) {
  const res = await client.requestJira(path, {
    method: options?.method ?? (options?.body ? 'POST' : 'GET'),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(options?.body ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`jira ${res.status}: ${text.slice(0, 400)}`);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

const FIELDS = 'summary,description,project,labels,components,assignee,reporter,status,priority,issuetype';

// -> { id, key, summary, description, projectKey, labels, components, status, statusCategory, assignee }
export async function getIssue(client, idOrKey) {
  const i = await jira(client, route`/rest/api/3/issue/${idOrKey}?fields=${FIELDS}`);
  return shapeIssue(i);
}

export function shapeIssue(i) {
  const f = i.fields ?? {};
  return {
    id: String(i.id),
    key: i.key,
    summary: f.summary ?? '',
    description: f.description,
    projectKey: f.project?.key,
    labels: f.labels ?? [],
    components: (f.components ?? []).map((c) => c.name),
    status: f.status?.name,
    statusCategory: f.status?.statusCategory?.key, // new | indeterminate | done
    assignee: f.assignee ? shapeUser(f.assignee) : null,
    reporter: f.reporter ? shapeUser(f.reporter) : null,
  };
}

export const shapeUser = (u) => ({
  accountId: u.accountId,
  name: u.displayName,
  accountType: u.accountType,
  appType: u.appType,
  isAgent: u.accountType === 'app' && u.appType === 'agent',
});

export async function getUser(client, accountId) {
  return shapeUser(await jira(client, route`/rest/api/3/user?accountId=${accountId}`));
}

// Comment on a work item. `paras` is a list of paragraphs; each is a list of strings or { text, href } / { text, strong }.
export function addComment(client, issueIdOrKey, paras) {
  const body = {
    type: 'doc',
    version: 1,
    content: paras.map((p) => ({
      type: 'paragraph',
      content: p.map((x) =>
        typeof x === 'string'
          ? { type: 'text', text: x }
          : { type: 'text', text: x.text, marks: [x.href ? { type: 'link', attrs: { href: x.href } } : { type: 'strong' }] },
      ),
    })),
  };
  return jira(client, route`/rest/api/3/issue/${issueIdOrKey}/comment`, { body: { body } });
}

// ADF -> plain text (enough for summaries and prompts).
export function adfText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  const inner = (node.content ?? []).map(adfText).join(node.type === 'doc' ? '\n' : '');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? `${inner}\n` : inner;
}

// Site-wide changes (Load demo data, Bitbucket setup) are for Jira admins only. Checked as the user.
export async function assertJiraAdmin(message) {
  const perms = await jira(asUser(), route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  if (!perms?.permissions?.ADMINISTER?.havePermission) throw new Error(message);
}
