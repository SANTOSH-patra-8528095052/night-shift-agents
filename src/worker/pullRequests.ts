import { redactSecrets, runCommand, type CommandResult, type CommandRunner } from "./process.js";
import {
  branchForIssue,
  isIssueBranch,
  isRecord,
  isRuleId,
  normalizeRepoPath,
  oneLine,
  shortPath
} from "./values.js";

export interface PullRequestConfig {
  /** An absolute path to gh, or "gh" to look it up on PATH. */
  readonly ghPath: string;
  /** The target repository as owner/name. */
  readonly repository: string;
  /** Working folder for gh. Commands always name the repository explicitly. */
  readonly workingDir: string;
  readonly baseBranch?: string;
  readonly timeoutMs?: number;
  readonly run?: CommandRunner;
}

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly branch: string;
  readonly labels: readonly string[];
}

export interface DraftRequest {
  readonly issueKey: string;
  readonly ruleId: string;
  readonly filePath: string;
  readonly line: number | null;
  readonly issueMessage: string;
}

export type PullRequestFailureReason =
  | "invalid_request"
  | "gh_failed"
  | "malformed_output"
  | "not_open"
  | "not_managed";

export interface PullRequestFailure {
  readonly ok: false;
  readonly reason: PullRequestFailureReason;
  readonly detail: string;
  readonly change: string;
}

export type PullRequestResult<T> = ({ readonly ok: true; readonly change: string } & T) | PullRequestFailure;

export interface PullRequests {
  /** Looks in every state: open, closed and merged. */
  findForIssue(issueKey: string): Promise<PullRequestResult<{ readonly pullRequest: PullRequest | null }>>;
  createDraft(
    request: DraftRequest
  ): Promise<PullRequestResult<{ readonly pullRequest: PullRequest; readonly created: boolean }>>;
  markReady(number: number): Promise<PullRequestResult<{ readonly pullRequest: PullRequest }>>;
  addNeedsHumanLabel(number: number): Promise<PullRequestResult<{ readonly pullRequest: PullRequest }>>;
}

class PullRequestError extends Error {
  readonly reason: PullRequestFailureReason;

  constructor(reason: PullRequestFailureReason, message: string) {
    super(message);
    this.name = "PullRequestError";
    this.reason = reason;
  }
}

interface GhClient {
  readonly baseBranch: string;
  attempt(args: readonly string[], input?: string): Promise<CommandResult>;
  json(args: readonly string[]): Promise<unknown>;
}

const needsHumanLabel = "needs-human";
const listLimit = 100;
const fields = "number,url,state,isDraft,headRefName,isCrossRepository,labels";
const statePriority: readonly PullRequestState[] = ["OPEN", "MERGED", "CLOSED"];

function failureText(result: CommandResult): string {
  return `${result.status}: ${oneLine(redactSecrets(result.stderr))}`;
}

function createClient(config: PullRequestConfig): GhClient {
  if (!/^[\w.-]+\/[\w.-]+$/.test(config.repository)) throw new TypeError("Invalid repository name");
  const baseBranch = config.baseBranch ?? "main";
  if (!/^\w[\w./-]*$/.test(baseBranch)) throw new TypeError("Invalid base branch");
  const run = config.run ?? runCommand;
  const attempt = (args: readonly string[], input?: string): Promise<CommandResult> =>
    run({
      executable: config.ghPath,
      args: [...args, "--repo", config.repository],
      cwd: config.workingDir,
      timeoutMs: config.timeoutMs ?? 60_000,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
      ...(input === undefined ? {} : { input })
    });
  return {
    baseBranch,
    attempt,
    async json(args: readonly string[]): Promise<unknown> {
      const result = await attempt(args);
      if (result.status !== "ok") throw new PullRequestError("gh_failed", failureText(result));
      try {
        return JSON.parse(result.stdout);
      } catch {
        throw new PullRequestError("malformed_output", "gh did not return valid JSON");
      }
    }
  };
}

function malformed(): PullRequestError {
  return new PullRequestError("malformed_output", "gh returned an unexpected shape");
}

function parseState(value: unknown): PullRequestState {
  const state = statePriority.find((candidate) => candidate === value);
  if (state === undefined) throw malformed();
  return state;
}

function parseNames(value: unknown): string[] {
  if (!Array.isArray(value)) throw malformed();
  return value.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.name !== "string") throw malformed();
    return entry.name;
  });
}

function parseUrl(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("https://") || !URL.canParse(value)) throw malformed();
  return value;
}

function parseNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw malformed();
  return value;
}

function parsePullRequest(value: unknown): PullRequest & { readonly isFork: boolean } {
  if (!isRecord(value)) throw malformed();
  const { isDraft, headRefName: branch, isCrossRepository: isFork } = value;
  const number = parseNumber(value.number);
  const url = parseUrl(value.url);
  if (typeof isDraft !== "boolean" || typeof isFork !== "boolean") throw malformed();
  if (typeof branch !== "string") throw malformed();
  const state = parseState(value.state);
  return { number, url, state, isDraft, branch, labels: parseNames(value.labels), isFork };
}

function withoutFork(parsed: PullRequest & { readonly isFork: boolean }): PullRequest {
  const { number, url, state, isDraft, branch, labels } = parsed;
  return { number, url, state, isDraft, branch, labels };
}

async function findByBranch(gh: GhClient, branch: string): Promise<PullRequest | null> {
  const value = await gh.json([
    "pr", "list", "--head", branch, "--state", "all", "--limit", String(listLimit), "--json", fields
  ]);
  if (!Array.isArray(value)) throw malformed();
  // A fork may use the same branch name, so its pull requests do not count.
  const own = value.map(parsePullRequest).filter((item) => !item.isFork && item.branch === branch);
  if (own.length === 0 && value.length >= listLimit) {
    throw new PullRequestError("malformed_output", "Too many pull requests to rule out an existing one");
  }
  for (const state of statePriority) {
    const match = own.find((item) => item.state === state);
    if (match !== undefined) return withoutFork(match);
  }
  return null;
}

/** Control characters are removed and the text is indented, so it renders as plain code. */
function buildBody(request: DraftRequest): string {
  const location = request.line === null ? request.filePath : `${request.filePath}:${String(request.line)}`;
  return [
    "Automated change for one SonarQube issue. One file was edited.",
    "",
    `    Issue: ${request.issueKey}`,
    `    Rule: ${request.ruleId}`,
    `    File: ${location}`,
    `    Message: ${oneLine(request.issueMessage, 500)}`,
    ""
  ].join("\n");
}

function requireBranch(issueKey: string): string {
  const branch = branchForIssue(issueKey);
  if (branch === null) throw new PullRequestError("invalid_request", "The issue key is not valid");
  return branch;
}

function requireDraft(request: DraftRequest): DraftRequest {
  const filePath = normalizeRepoPath(request.filePath);
  const hasValidLine = request.line === null || (Number.isSafeInteger(request.line) && request.line > 0);
  if (filePath === null || !hasValidLine || !isRuleId(request.ruleId)) {
    throw new PullRequestError("invalid_request", "The pull request details are not valid");
  }
  return { ...request, filePath };
}

async function createDraft(
  gh: GhClient,
  request: DraftRequest
): Promise<PullRequestResult<{ readonly pullRequest: PullRequest; readonly created: boolean }>> {
  const branch = requireBranch(request.issueKey);
  const draft = requireDraft(request);
  const existing = await findByBranch(gh, branch);
  if (existing !== null) {
    const change = `Found existing pull request #${String(existing.number)}.`;
    return { ok: true, pullRequest: existing, created: false, change };
  }
  const title = oneLine(`Fix ${draft.ruleId} in ${shortPath(draft.filePath)}`);
  const result = await gh.attempt(
    [
      "pr", "create", "--draft", "--base", gh.baseBranch, "--head", branch,
      "--title", title, "--body-file", "-"
    ],
    buildBody(draft)
  );
  // Look again even after an error: the request may have reached GitHub.
  const pullRequest = await findByBranch(gh, branch);
  if (pullRequest === null) throw new PullRequestError("gh_failed", failureText(result));
  const change = oneLine(
    `Opened draft pull request #${String(pullRequest.number)} for ${draft.ruleId} in ${shortPath(draft.filePath)}.`
  );
  return { ok: true, pullRequest, created: true, change };
}

/** Only open pull requests from this worker's own branches may be changed. */
async function viewManaged(gh: GhClient, number: number): Promise<PullRequest> {
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new PullRequestError("invalid_request", "The pull request number is not valid");
  }
  const parsed = parsePullRequest(await gh.json(["pr", "view", String(number), "--json", fields]));
  if (parsed.isFork || !isIssueBranch(parsed.branch)) {
    throw new PullRequestError("not_managed", "The pull request was not opened from an issue branch");
  }
  if (parsed.state !== "OPEN") {
    throw new PullRequestError("not_open", `The pull request is ${parsed.state.toLowerCase()}`);
  }
  return withoutFork(parsed);
}

async function markReady(
  gh: GhClient,
  number: number
): Promise<PullRequestResult<{ readonly pullRequest: PullRequest }>> {
  const before = await viewManaged(gh, number);
  const change = `Pull request #${String(number)} is ready for review.`;
  if (!before.isDraft) return { ok: true, pullRequest: before, change };
  const result = await gh.attempt(["pr", "ready", String(number)]);
  const after = await viewManaged(gh, number);
  if (after.isDraft) throw new PullRequestError("gh_failed", failureText(result));
  return { ok: true, pullRequest: after, change };
}

function parseListing(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new PullRequestError("malformed_output", "gh did not return valid JSON");
  }
}

async function ensureLabelExists(gh: GhClient): Promise<void> {
  // gh prints nothing at all, not "[]", when no label matches.
  const listing = await gh.attempt(["label", "list", "--search", needsHumanLabel, "--limit", "100", "--json", "name"]);
  if (listing.status !== "ok") throw new PullRequestError("gh_failed", failureText(listing));
  const names = listing.stdout.trim() === "" ? [] : parseNames(parseListing(listing.stdout));
  if (names.some((name) => name.toLowerCase() === needsHumanLabel)) return;
  // A failure here shows up when the label is added.
  await gh.attempt([
    "label", "create", needsHumanLabel, "--description", "A person must review this change"
  ]);
}

async function addNeedsHumanLabel(
  gh: GhClient,
  number: number
): Promise<PullRequestResult<{ readonly pullRequest: PullRequest }>> {
  const before = await viewManaged(gh, number);
  const hasLabel = (item: PullRequest): boolean =>
    item.labels.some((label) => label.toLowerCase() === needsHumanLabel);
  const change = `Pull request #${String(number)} has the ${needsHumanLabel} label.`;
  if (hasLabel(before)) return { ok: true, pullRequest: before, change };
  await ensureLabelExists(gh);
  const result = await gh.attempt(["pr", "edit", String(number), "--add-label", needsHumanLabel]);
  const after = await viewManaged(gh, number);
  if (!hasLabel(after)) throw new PullRequestError("gh_failed", failureText(result));
  return { ok: true, pullRequest: after, change };
}

function toFailure(error: unknown): PullRequestFailure {
  if (!(error instanceof PullRequestError)) throw error;
  return {
    ok: false,
    reason: error.reason,
    detail: error.message,
    change: `Pull request step stopped: ${error.reason}.`
  };
}

async function guarded<T>(operation: () => Promise<PullRequestResult<T>>): Promise<PullRequestResult<T>> {
  try {
    return await operation();
  } catch (error) {
    return toFailure(error);
  }
}

/** Manages pull requests through gh. There is deliberately no way to merge. */
export function createPullRequests(config: PullRequestConfig): PullRequests {
  const gh = createClient(config);
  return {
    findForIssue: (issueKey) =>
      guarded(async () => {
        const pullRequest = await findByBranch(gh, requireBranch(issueKey));
        const change =
          pullRequest === null
            ? "No pull request exists for the issue branch."
            : `Found existing pull request #${String(pullRequest.number)}.`;
        return { ok: true, pullRequest, change };
      }),
    createDraft: (request) => guarded(() => createDraft(gh, request)),
    markReady: (number) => guarded(() => markReady(gh, number)),
    addNeedsHumanLabel: (number) => guarded(() => addNeedsHumanLabel(gh, number))
  };
}
