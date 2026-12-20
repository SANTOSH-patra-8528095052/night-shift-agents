import { isRecord } from "./http.js";
import type { GateStatus, IssueVerification, PullRequestAnalysis, SonarImpact, SonarIssue } from "./client.js";

type JsonObject = Record<string, unknown>;

export interface IssuePage {
  readonly total: number;
  readonly issues: readonly JsonObject[];
  readonly body: JsonObject;
}

const OPEN_STATUSES: readonly string[] = ["OPEN", "CONFIRMED", "REOPENED"];

function invalid(field: string): never {
  throw new Error(`Invalid Sonar response: missing or malformed ${field}`);
}

function readObject(value: unknown, field: string): JsonObject {
  return isRecord(value) ? value : invalid(field);
}

function readList(value: unknown, field: string): readonly unknown[] {
  return Array.isArray(value) ? value : invalid(field);
}

function readText(value: unknown, field: string): string {
  return typeof value === "string" && value !== "" ? value : invalid(field);
}

function readCount(value: unknown, field: string): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : invalid(field);
}

function readLine(value: unknown): number | null {
  return value === undefined ? null : readCount(value, "issue line");
}

function readType(value: unknown): SonarIssue["type"] {
  const type = readText(value, "issue type");
  switch (type) {
    case "BUG":
    case "VULNERABILITY":
    case "CODE_SMELL":
    case "SECURITY_HOTSPOT":
      return type;
    default:
      return "UNKNOWN";
  }
}

function readImpact(value: unknown): SonarImpact {
  const impact = readObject(value, "issue impacts");
  return {
    softwareQuality: readText(impact.softwareQuality, "issue impacts softwareQuality"),
    severity: readText(impact.severity, "issue impacts severity")
  };
}

/** Turns "project:src/a.ts" into "src/a.ts". A project-level issue keeps the project key. */
function readFilePath(issue: JsonObject): string {
  const project = readText(issue.project, "issue project");
  const component = readText(issue.component, "issue component");
  if (component === project) return component;

  const prefix = `${project}:`;
  if (!component.startsWith(prefix)) return invalid("issue component");
  return readText(component.slice(prefix.length), "issue component");
}

export function parseIssue(issue: JsonObject): SonarIssue {
  return {
    key: readText(issue.key, "issue key"),
    rule: readText(issue.rule, "issue rule"),
    type: readType(issue.type),
    severity: readText(issue.severity, "issue severity"),
    tags: readList(issue.tags, "issue tags").map((tag) => readText(tag, "issue tags")),
    impacts: readList(issue.impacts, "issue impacts").map(readImpact),
    component: readFilePath(issue),
    line: readLine(issue.line),
    message: readText(issue.message, "issue message")
  };
}

export function parseIssuePage(value: unknown): IssuePage {
  const body = readObject(value, "body");
  const paging = readObject(body.paging, "paging");
  return {
    total: readCount(paging.total, "paging total"),
    issues: readList(body.issues, "issues").map((issue) => readObject(issue, "issue")),
    body
  };
}

export function parseGateStatus(value: unknown): GateStatus {
  const projectStatus = readObject(readObject(value, "body").projectStatus, "projectStatus");
  switch (projectStatus.status) {
    case "OK":
      return "passed";
    case "ERROR":
    case "WARN":
      return "failed";
    case "NONE":
      return "pending";
    default:
      return invalid("projectStatus status");
  }
}

export function parsePullRequestAnalysis(value: unknown, pullRequest: number): PullRequestAnalysis | null {
  const list = readList(readObject(value, "body").pullRequests, "pullRequests");
  const entry = list.map((item) => readObject(item, "pull request")).find((item) => item.key === String(pullRequest));
  if (entry?.commit === undefined || entry.status === undefined) return null;
  const commitSha = readText(readObject(entry.commit, "commit").sha, "commit sha");
  const status = readObject(entry.status, "status").qualityGateStatus;
  const gate = parseGateStatus({ projectStatus: { status: status ?? "NONE" } });
  return { commitSha, gate };
}

export function parseRuleName(value: unknown): string {
  return readText(readObject(readObject(value, "body").rule, "rule").name, "rule name");
}

function fileIsAnalysed(body: JsonObject, component: unknown): boolean {
  const files = readList(body.components, "components");
  return files.some((file) => isRecord(file) && file.key === component && file.enabled === true);
}

/**
 * Only an analysis sets CLOSED + FIXED. Sonar also uses it when the whole file was
 * deleted or excluded, marking the file disabled, so that case is not a confirmed fix.
 */
export function parseVerification(value: unknown, issueKey: string): IssueVerification {
  const { total, issues, body } = parseIssuePage(value);
  if (total !== issues.length) return invalid("issue count");

  const [issue] = issues;
  if (issue === undefined) return "unknown";
  if (issue.key !== issueKey) return invalid("issue key");

  const status = readText(issue.status, "issue status");
  if (OPEN_STATUSES.includes(status)) return "open";

  const fixed = status === "CLOSED" && issue.resolution === "FIXED";
  return fixed && fileIsAnalysed(body, issue.component) ? "resolved" : "unknown";
}
