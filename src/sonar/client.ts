import { createGetJson, SonarHttpError } from "./http.js";
import type { GetJson } from "./http.js";
import {
  parseGateStatus,
  parseIssue,
  parseIssuePage,
  parsePullRequestAnalysis,
  parseRuleName,
  parseVerification
} from "./parse.js";

export interface SonarImpact {
  readonly softwareQuality: string;
  readonly severity: string;
}

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly type: 'BUG' | 'VULNERABILITY' | 'CODE_SMELL' | 'SECURITY_HOTSPOT' | 'UNKNOWN';
  readonly severity: string;
  readonly tags: readonly string[];
  readonly impacts: readonly SonarImpact[];
  readonly component: string;
  readonly line: number | null;
  readonly message: string;
}

export type GateStatus = 'passed' | 'failed' | 'pending';

export type GateTarget =
  | { readonly branch: string; readonly pullRequest?: never }
  | { readonly pullRequest: number; readonly branch?: never };

export type IssueVerification = 'resolved' | 'open' | 'unknown';

/** The latest analysis of a pull request: which commit was analysed and what the gate said. */
export interface PullRequestAnalysis {
  readonly commitSha: string;
  readonly gate: GateStatus;
}

export interface SonarClient {
  fetchOpenIssues(projectKey: string, branch?: string): Promise<SonarIssue[]>;
  /** 'pending' includes a target Sonar does not know yet, so callers must limit their polling. */
  getGateStatus(projectKey: string, target: GateTarget): Promise<GateStatus>;
  /**
   * Reads the issue as of the last main branch analysis. Sonar Cloud cannot say that a
   * pull request fixes an issue, so a fixed issue stays 'open' until the merge is analysed.
   */
  verifyIssue(issueKey: string): Promise<IssueVerification>;
  /** Null until Sonar has analysed the pull request. */
  getPullRequestAnalysis(projectKey: string, pullRequest: number): Promise<PullRequestAnalysis | null>;
  getRuleName(organization: string, ruleId: string): Promise<string>;
}

const ISSUE_SEARCH_PATH = "/api/issues/search";
const GATE_STATUS_PATH = "/api/qualitygates/project_status";
const PAGE_SIZE = 100;

async function fetchOpenIssues(
  getJson: GetJson,
  projectKey: string,
  branch: string | undefined
): Promise<SonarIssue[]> {
  const issues = new Map<string, SonarIssue>();
  let total = 0;
  let page = 1;

  do {
    const query = { componentKeys: projectKey, branch, resolved: "false", ps: PAGE_SIZE, p: page };
    const result = parseIssuePage(await getJson(ISSUE_SEARCH_PATH, query));
    for (const issue of result.issues.map(parseIssue)) issues.set(issue.key, issue);
    total = result.total;
    page++;
  } while ((page - 1) * PAGE_SIZE < total);

  if (issues.size !== total) {
    throw new Error(
      `Incomplete Sonar issue list: got ${String(issues.size)} distinct issues of ${String(total)}`
    );
  }
  return [...issues.values()];
}

function checkTarget(target: GateTarget): void {
  if (target.pullRequest === undefined) {
    if (target.branch.trim() === "") throw new Error("Branch name is empty");
    return;
  }
  if (!Number.isSafeInteger(target.pullRequest) || target.pullRequest < 1) {
    throw new Error(`Invalid pull request number ${String(target.pullRequest)}`);
  }
}

/** Sonar answers 404 for a pull request or branch until its first analysis is done. */
function isNotAnalysedYet(error: unknown): boolean {
  if (!(error instanceof SonarHttpError) || error.status !== 404) return false;
  const { detail } = error;
  const namesTarget = detail.includes(" of pull request '") || detail.includes(" on branch '");
  return namesTarget && detail.endsWith(" not found");
}

async function getGateStatus(
  getJson: GetJson,
  projectKey: string,
  target: GateTarget
): Promise<GateStatus> {
  checkTarget(target);
  const { branch, pullRequest } = target;
  try {
    return parseGateStatus(await getJson(GATE_STATUS_PATH, { projectKey, branch, pullRequest }));
  } catch (error) {
    if (isNotAnalysedYet(error)) return "pending";
    throw error;
  }
}

async function verifyIssue(getJson: GetJson, issueKey: string): Promise<IssueVerification> {
  if (issueKey.trim() === "") throw new Error("Sonar issue key is empty");
  const body = await getJson(ISSUE_SEARCH_PATH, { issues: issueKey, ps: 1, p: 1 });
  return parseVerification(body, issueKey);
}

export function createSonarClient(baseUrl: string, token: string | null): SonarClient {
  const getJson = createGetJson(baseUrl, token);
  return {
    fetchOpenIssues: (projectKey, branch) => fetchOpenIssues(getJson, projectKey, branch),
    getGateStatus: (projectKey, target) => getGateStatus(getJson, projectKey, target),
    verifyIssue: (issueKey) => verifyIssue(getJson, issueKey),
    getPullRequestAnalysis: async (projectKey, pullRequest): Promise<PullRequestAnalysis | null> => {
      checkTarget({ pullRequest });
      const body = await getJson("/api/project_pull_requests/list", { project: projectKey });
      return parsePullRequestAnalysis(body, pullRequest);
    },
    getRuleName: async (organization, ruleId) =>
      parseRuleName(await getJson("/api/rules/show", { organization, key: ruleId }))
  };
}
