export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly type: 'BUG' | 'VULNERABILITY' | 'CODE_SMELL';
  readonly severity: string;
  readonly tags: readonly string[];
  readonly component: string;
  readonly line: number | null;
  readonly message: string;
}

export type GateStatus = 'passed' | 'failed' | 'pending';

export interface SonarClient {
  fetchOpenIssues(projectKey: string, branch?: string): Promise<SonarIssue[]>;
  getGateStatus(projectKey: string, branch: string): Promise<GateStatus>;
  isIssueResolved(issueKey: string): Promise<boolean>;
}

const ISSUE_SEARCH_PATH = '/api/issues/search';
const GATE_STATUS_PATH = '/api/qualitygates/project_status';

const OPEN_STATUS = 'OPEN';
const PAGE_SIZE = 100;

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 4;
const INITIAL_BACKOFF_MS = 50;

function stripComponentPrefix(component: string): string {
  const idx = component.indexOf(':');
  return idx === -1 ? component : component.slice(idx + 1);
}

function normalizeIssueType(typeRaw: unknown): SonarIssue['type'] {
  const type = typeof typeRaw === 'string' ? typeRaw : '';
  if (type === 'BUG') return 'BUG';
  if (type === 'VULNERABILITY') return 'VULNERABILITY';
  if (type === 'CODE_SMELL') return 'CODE_SMELL';
  return 'BUG';
}

function mapIssue(raw: unknown): SonarIssue {
  const issue = raw as Record<string, unknown>;

  const key = typeof issue.key === 'string' ? issue.key : '';
  const rule = typeof issue.rule === 'string' ? issue.rule : '';
  const type = normalizeIssueType(issue.type);
  const severity = typeof issue.severity === 'string' ? issue.severity : '';
  const tags = Array.isArray(issue.tags)
    ? issue.tags.filter((t) => typeof t === 'string')
    : [];
  const component = stripComponentPrefix(
    typeof issue.component === 'string' ? issue.component : ''
  );
  const line = typeof issue.line === 'number' ? issue.line : null;
  const message = typeof issue.message === 'string' ? issue.message : '';

  return {
    key,
    rule,
    type,
    severity,
    tags,
    component,
    line,
    message
  };
}

function asPageTotal(raw: unknown): number {
  const obj = raw as Record<string, unknown>;
  const paging = obj.paging as Record<string, unknown> | undefined;
  const pagingTotal = paging?.total;

  if (typeof pagingTotal === 'number') return pagingTotal;

  const total = obj.total;
  if (typeof total === 'number') return total;

  const issuesRaw = Array.isArray(obj.issues) ? obj.issues : [];
  return issuesRaw.length;
}

function mapOpenIssuesResponse(raw: unknown): { issues: SonarIssue[]; total: number } {
  const obj = raw as Record<string, unknown>;
  const issuesRaw = Array.isArray(obj.issues) ? obj.issues : [];
  const issues = issuesRaw.map(mapIssue);
  const total = asPageTotal(raw);
  return { issues, total };
}

function buildUrl(
  baseUrl: string,
  path: string,
  query: Record<string, string | number | undefined>
): string {
  const base = baseUrl.replace(/\/+$/, '');
  const url = new URL(base + path);

  for (const [k, v] of Object.entries(query)) {
    if (v === undefined) continue;
    url.searchParams.set(k, String(v));
  }

  return url.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException) return err.name === 'AbortError';
  if (!err || typeof err !== 'object') return false;

  const maybe = err as { name?: unknown };
  return maybe.name === 'AbortError';
}

function sonarError(status: number): Error {
  return new Error('Sonar request failed with status ' + String(status));
}

async function fetchJsonWithRetry(url: string, token: string): Promise<unknown> {
  let delayMs = INITIAL_BACKOFF_MS;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();

    const timeoutId = setTimeout(() => {
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: 'Bearer ' + token
        },
        signal: controller.signal
      });

      if (res.ok) {
        return await res.json();
      }

      const status = res.status;
      if (isRetryableStatus(status) && attempt < MAX_ATTEMPTS) {
        await sleep(delayMs);
        delayMs *= 2;
        continue;
      }

      throw sonarError(status);
    } catch (err) {
      if (isAbortError(err)) {
        throw new Error('Request aborted');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  // unreachable
  throw new Error('Request failed');
}

async function fetchIssuesPage(params: {
  baseUrl: string;
  token: string;
  projectKey: string;
  branch: string | undefined;
  p: number;
}): Promise<{ issues: SonarIssue[]; total: number }> {
  const { baseUrl, token, projectKey, branch, p } = params;

  const url = buildUrl(baseUrl, ISSUE_SEARCH_PATH, {
    componentKeys: projectKey,
    branch,
    statuses: OPEN_STATUS,
    ps: PAGE_SIZE,
    p
  });

  const json = await fetchJsonWithRetry(url, token);
  return mapOpenIssuesResponse(json);
}

async function fetchOpenIssuesImpl(params: {
  baseUrl: string;
  token: string;
  projectKey: string;
  branch: string | undefined;
}): Promise<SonarIssue[]> {
  const first = await fetchIssuesPage({
    baseUrl: params.baseUrl,
    token: params.token,
    projectKey: params.projectKey,
    branch: params.branch,
    p: 1
  });

  const total = first.total;
  if (total === 0) return [];

  const maxPages = Math.ceil(total / PAGE_SIZE);
  const results: SonarIssue[] = [...first.issues];

  for (let p = 2; p <= maxPages; p++) {
    const page = await fetchIssuesPage({
      baseUrl: params.baseUrl,
      token: params.token,
      projectKey: params.projectKey,
      branch: params.branch,
      p
    });
    results.push(...page.issues);
  }

  return results.slice(0, total);
}

async function getGateStatusImpl(params: {
  baseUrl: string;
  token: string;
  projectKey: string;
  branch: string;
}): Promise<GateStatus> {
  const url = buildUrl(params.baseUrl, GATE_STATUS_PATH, {
    projectKey: params.projectKey,
    branch: params.branch
  });

  const json = await fetchJsonWithRetry(url, params.token);
  const obj = json as Record<string, unknown>;

  const projectStatus = obj.projectStatus as Record<string, unknown> | undefined;
  const status = projectStatus?.status;

  if (status === 'OK') return 'passed';
  if (status === 'ERROR') return 'failed';
  return 'pending';
}

async function isIssueResolvedImpl(params: {
  baseUrl: string;
  token: string;
  issueKey: string;
}): Promise<boolean> {
  const url = buildUrl(params.baseUrl, ISSUE_SEARCH_PATH, {
    issues: params.issueKey,
    statuses: OPEN_STATUS,
    ps: 1,
    p: 1
  });

  const json = await fetchJsonWithRetry(url, params.token);
  const mapped = mapOpenIssuesResponse(json);
  return mapped.issues.length === 0;
}

export function createSonarClient(baseUrl: string, token: string): SonarClient {
  return {
    fetchOpenIssues: async (
      projectKey: string,
      branch?: string
    ): Promise<SonarIssue[]> => {
      return fetchOpenIssuesImpl({ baseUrl, token, projectKey, branch });
    },
    getGateStatus: async (
      projectKey: string,
      branch: string
    ): Promise<GateStatus> => {
      return getGateStatusImpl({ baseUrl, token, projectKey, branch });
    },
    isIssueResolved: async (issueKey: string): Promise<boolean> => {
      return isIssueResolvedImpl({ baseUrl, token, issueKey });
    }
  };
}
