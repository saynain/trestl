import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import type { Provider, RepositoryOption } from '../shared/git.ts';
export type { Provider } from '../shared/git.ts';
export class ProviderRequestError extends Error {
  constructor(
    readonly providerStatus: number,
    message: string,
  ) {
    super(message);
  }
}

export interface RepositorySource {
  provider: Provider;
  baseUrl: string;
  repository: string;
}
export interface SourceComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}
export interface SourceIssue {
  id: string;
  number: number;
  title: string;
  description: string;
  closed: boolean;
  externalUrl: string;
  labels: string[];
  assignees: string[];
  version?: number;
  comments: SourceComment[];
}

function key(secret: string): Buffer {
  if (secret.length < 32)
    throw new Error(
      'APP_SECRET must contain at least 32 characters to configure repository integrations.',
    );
  return createHash('sha256').update(secret).digest();
}

/** AES-GCM authenticates both the credential and its integration identity. */
export function encryptToken(token: string, secret: string, integrationId: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(secret), nonce);
  cipher.setAAD(Buffer.from(integrationId));
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [nonce, cipher.getAuthTag(), encrypted]
    .map((value) => value.toString('base64url'))
    .join('.');
}

export function decryptToken(value: string, secret: string, integrationId: string): string {
  const [nonce, tag, encrypted] = value.split('.').map((part) => Buffer.from(part, 'base64url'));
  if (!nonce || !tag || !encrypted) throw new Error('Invalid credential envelope.');
  const decipher = createDecipheriv('aes-256-gcm', key(secret), nonce);
  decipher.setAAD(Buffer.from(integrationId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

/** Operators explicitly trust the exact origins that may receive provider credentials. */
export function validateSource(
  source: RepositorySource,
  allowedOrigins: string[] = [],
): RepositorySource {
  if (
    !(source.provider === 'gitlab' ? /^[\w.-]+(?:\/[\w.-]+)+$/ : /^[\w.-]+\/[\w.-]+$/).test(
      source.repository,
    ) ||
    source.repository.split('/').some((part) => part === '.' || part === '..')
  ) {
    throw new Error('Repository must be in owner/repository format.');
  }
  let url: URL;
  try {
    url = new URL(source.baseUrl);
  } catch {
    throw new Error('Invalid provider base URL.');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['https:', 'http:'].includes(url.protocol)
  ) {
    throw new Error('Provider URL must be HTTP(S) without credentials, query, or fragment.');
  }
  const trusted = allowedOrigins.some((origin) => origin.replace(/\/$/, '') === url.origin);
  const github = source.provider === 'github' && url.origin === 'https://api.github.com';
  if (!github && !(source.provider === 'gitlab' && url.origin === 'https://gitlab.com') && !trusted)
    throw new Error(
      'Provider origin is not permitted. Add its exact origin to INTEGRATION_ALLOWED_ORIGINS.',
    );
  // A configured HTTP origin is deliberately permitted for internal installations.
  const path = url.pathname.replace(/\/+$/, '');
  if (source.provider === 'github' && github && path)
    throw new Error('GitHub base URL must be https://api.github.com.');
  if (/%|\.\./.test(path)) throw new Error('Provider base path is invalid.');
  const canonicalPath =
    source.provider === 'gitea'
      ? path.replace(/\/api\/v1$/, '')
      : source.provider === 'gitlab'
        ? path.replace(/\/api\/v4$/, '')
        : path;
  return {
    ...source,
    repository: source.repository.trim(),
    baseUrl: `${url.origin}${canonicalPath}`,
  };
}

interface FetchOptions {
  allowedOrigins?: string[];
  fetch?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  beforeWrite?: () => Promise<void>;
  maxPages?: number;
  pageSize?: number;
  bearer?: boolean;
  since?: string;
  openOnly?: boolean;
  include?: (issue: SourceIssue) => boolean;
}
type JsonRecord = Record<string, unknown>;
function record(value: unknown): JsonRecord {
  return typeof value === 'object' && value !== null ? (value as JsonRecord) : {};
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
function sourceId(value: unknown): string {
  if (
    (typeof value === 'string' && /^\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  )
    return String(value);
  throw new Error('Provider returned an invalid issue or comment identifier.');
}
function date(value: unknown): string {
  const parsed = new Date(string(value));
  return Number.isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
}

export async function readJson(response: Response): Promise<unknown> {
  const maxBytes = 5 * 1024 * 1024;
  if (Number(response.headers.get('content-length') || 0) > maxBytes)
    throw new Error('Provider response exceeded the 5 MB limit.');
  if (!response.body) throw new Error('Provider returned an empty response.');
  const reader = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.length;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new Error('Provider response exceeded the 5 MB limit.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Provider returned invalid JSON.');
  }
}

export type IssueEdit = Partial<
  Pick<SourceIssue, 'title' | 'description' | 'closed' | 'assignees' | 'labels'>
>;

export function webRoot(source: Pick<RepositorySource, 'baseUrl' | 'provider'>) {
  return source.baseUrl === 'https://api.github.com'
    ? 'https://github.com'
    : source.provider === 'github'
      ? source.baseUrl.replace(/\/api\/v3$/, '')
      : source.baseUrl;
}

/** Each client is pinned to a saved origin. Never send a token to a returned URL. */
export function repositoryClient(
  input: RepositorySource,
  token: string,
  options: FetchOptions = {},
) {
  const source = validateSource(input, options.allowedOrigins);
  const lab = source.provider === 'gitlab',
    tea = source.provider === 'gitea';
  const base = source.baseUrl + (tea ? '/api/v1' : lab ? '/api/v4' : '');
  const repo = lab
    ? '/projects/' + encodeURIComponent(source.repository)
    : '/repos/' + source.repository;
  const issues = repo + '/issues';
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 120000);
  const deadline = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  let bytes = 0;
  async function request(path: string, method = 'GET', data?: JsonRecord) {
    if (method !== 'GET') await options.beforeWrite?.();
    try {
      const response = await (options.fetch ?? fetch)(base + path, {
        method,
        redirect: 'error',
        signal: deadline,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Trestl',
          Authorization: (tea && !options.bearer ? 'token ' : 'Bearer ') + token,
          ...(data ? { 'Content-Type': 'application/json' } : {}),
          ...(source.provider === 'github' ? { 'X-GitHub-Api-Version': '2022-11-28' } : {}),
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ProviderRequestError(
          response.status,
          'Provider request failed (HTTP ' +
            response.status +
            '). Check repository access, issue permissions and rate limits.',
        );
      }
      const body = await readJson(response);
      bytes += Buffer.byteLength(JSON.stringify(body));
      if (bytes > 50 * 1024 * 1024)
        throw new Error('Repository synchronization exceeded the 50 MB limit.');
      return { body, headers: response.headers };
    } catch (e) {
      if (deadline.aborted) throw new Error('Repository synchronization timed out.');
      if (e instanceof TypeError)
        throw new Error(
          'Could not reach the provider. Verify its URL, TLS certificate and redirect configuration.',
        );
      throw e;
    }
  }
  async function* pages(path: string, query: Record<string, string> = {}, key?: string) {
    const count = Math.min(options.pageSize ?? 100, 100);
    for (let page = 1; page <= (options.maxPages ?? 100); page++) {
      const params = new URLSearchParams({
        ...query,
        page: String(page),
        [tea ? 'limit' : 'per_page']: String(count),
      });
      const { body, headers } = await request(path + '?' + params);
      const values = key ? record(body)[key] : body;
      if (!Array.isArray(values)) throw new Error('Provider returned an invalid list.');
      for (const value of values) yield record(value);
      const link = headers.get('link');
      if (
        !values.length ||
        (link && !/rel="?next"?/.test(link)) ||
        headers.get('x-next-page') === ''
      )
        return;
    }
    throw new Error('Provider pagination exceeded the safety limit.');
  }
  function parseIssue(row: JsonRecord): SourceIssue {
    const number = Number(lab ? row.iid : row.number);
    if (!Number.isSafeInteger(number) || number < 1 || row.pull_request || row.confidential)
      throw new Error(
        'Provider returned an unexpected issue. Pull requests and confidential issues are not supported.',
      );
    const labels = (Array.isArray(row.labels) ? row.labels : [])
      .map((v) => string(lab ? v : record(v).name))
      .filter(Boolean);
    return {
      id: sourceId(row.id),
      number,
      title: string(row.title).slice(0, 500) || 'Issue #' + number,
      description: string(lab ? row.description : row.body).slice(0, 200000),
      closed: row.state === 'closed',
      labels,
      comments: [],
      assignees: (Array.isArray(row.assignees) ? row.assignees : row.assignee ? [row.assignee] : [])
        .map((v) => (lab ? sourceId(record(v).id) : string(record(v).login)))
        .filter(Boolean),
      version: typeof row.lock_version === 'number' ? row.lock_version : undefined,
      externalUrl:
        webRoot(source) + '/' + source.repository + (lab ? '/-' : '') + '/issues/' + number,
    };
  }
  function parseComment(row: JsonRecord): SourceComment {
    return {
      id: sourceId(row.id),
      body: string(row.body).slice(0, 200000),
      author: string(lab ? record(row.author).username : record(row.user).login) || 'unknown',
      createdAt: date(row.created_at),
    };
  }
  function commentPath(n: number) {
    return issues + '/' + n + (lab ? '/notes' : '/comments');
  }
  async function comments(n: number) {
    const list: SourceComment[] = [];
    if (tea) {
      // The per-issue Gitea endpoint returns all comments and ignores pagination.
      const { body } = await request(commentPath(n));
      if (!Array.isArray(body)) throw new Error('Provider returned invalid comments.');
      return body.map((v) => parseComment(record(v)));
    }
    for await (const row of pages(commentPath(n)))
      if (!row.system && !row.internal && !row.confidential) list.push(parseComment(row));
    return list;
  }
  async function* list(since?: string, openOnly = false) {
    const query: Record<string, string> = { state: openOnly ? (lab ? 'opened' : 'open') : 'all' };
    if (tea) query.type = 'issues';
    else if (lab) Object.assign(query, { scope: 'all', order_by: 'created_at', sort: 'asc' });
    else Object.assign(query, { sort: 'created', direction: 'asc' });
    if (since) query[lab ? 'updated_after' : 'since'] = since;
    for await (const row of pages(issues, query))
      if (!row.pull_request && !row.confidential) yield parseIssue(row);
  }
  async function get(n: number) {
    if (!Number.isSafeInteger(n) || n < 1) throw new Error('Provider issue number is invalid.');
    const issue = parseIssue(record((await request(issues + '/' + n)).body));
    if (issue.number !== n) throw new Error('Provider issue number did not match.');
    return issue;
  }
  async function save(edit: IssueEdit, previous?: SourceIssue) {
    const body: JsonRecord = {
      title: edit.title,
      [lab ? 'description' : 'body']: edit.description,
    };
    if (previous && edit.closed !== undefined) {
      if (lab) body.state_event = edit.closed ? 'close' : 'reopen';
      else body.state = edit.closed ? 'closed' : 'open';
    }
    if (lab && previous?.version !== undefined) body.lock_version = previous.version;
    if (edit.assignees)
      body[lab ? 'assignee_ids' : 'assignees'] = lab ? edit.assignees.map(Number) : edit.assignees;
    let ids: number[] | undefined;
    if (edit.labels) {
      if (tea) {
        const map = new Map<string, number>();
        for await (const l of pages(repo + '/labels'))
          map.set(string(l.name).toLowerCase(), Number(sourceId(l.id)));
        ids = edit.labels.map((name) => {
          const id = map.get(name.toLowerCase());
          if (!id) throw new Error('Repository label missing. Create the label in Gitea first.');
          return id;
        });
        if (!previous) body.labels = ids;
      } else body.labels = lab ? edit.labels.join(',') : edit.labels;
    }
    let issue = previous;
    if (!previous || Object.values(body).some((value) => value !== undefined)) {
      const result = await request(
        issues + (previous ? '/' + previous.number : ''),
        previous ? (lab ? 'PUT' : 'PATCH') : 'POST',
        body,
      );
      issue = parseIssue(record(result.body));
      if (previous && previous.id !== issue.id) throw new Error('Provider issue identity changed.');
    }
    if (tea && ids && previous) {
      await request(issues + '/' + previous.number + '/labels', 'PUT', { labels: ids });
      issue = await get(previous.number);
    }
    return issue!;
  }
  async function repositories(installation: boolean, githubUser: boolean) {
    const result = new Map<string, RepositoryOption>();
    async function collect(path: string, wrapped = false) {
      for await (const row of pages(
        path,
        lab ? { membership: 'true' } : {},
        wrapped ? 'repositories' : undefined,
      )) {
        const name = string(lab ? row.path_with_namespace : row.full_name);
        if (!name || row.has_issues === false || row.issues_enabled === false) continue;
        try {
          validateSource({ ...source, repository: name }, options.allowedOrigins);
        } catch {
          continue;
        }
        result.set(name, {
          name,
          private: lab ? row.visibility !== 'public' : row.private !== false,
          archived: !!row.archived,
        });
      }
    }
    if (githubUser) {
      for await (const i of pages('/user/installations', {}, 'installations')) {
        if (!i.suspended_at)
          await collect('/user/installations/' + sourceId(i.id) + '/repositories', true);
      }
    } else if (installation) await collect('/installation/repositories', true);
    else await collect(lab ? '/projects' : '/user/repos');
    return [...result.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  async function reply(n: number, body: string) {
    return parseComment(record((await request(commentPath(n), 'POST', { body })).body));
  }
  return { list, get, comments, save, reply, repositories };
}

export async function fetchRepository(
  source: RepositorySource,
  token: string,
  options: FetchOptions = {},
) {
  const client = repositoryClient(source, token, options),
    result: SourceIssue[] = [];
  for await (const issue of client.list(options.since, options.openOnly)) {
    if (options.include && !options.include(issue)) continue;
    issue.comments = await client.comments(issue.number);
    result.push(issue);
  }
  return result;
}

export async function fetchIssue(
  input: RepositorySource,
  number: number,
  token: string,
  options: FetchOptions = {},
) {
  const {
    comments: _comments,
    labels: _labels,
    assignees: _assignees,
    version: _version,
    ...issue
  } = await repositoryClient(input, token, { timeoutMs: 15000, ...options }).get(number);
  return {
    ...issue,
    description: issue.description.slice(0, 3000),
    provider: input.provider,
    repository: input.repository,
  };
}
