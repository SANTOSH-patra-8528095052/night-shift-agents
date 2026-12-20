import { realpath } from "node:fs/promises";
import path from "node:path";

import {
  redactSecrets,
  runCommand,
  type CommandResult,
  type CommandRunner,
  type Environment
} from "./process.js";
import {
  branchForIssue,
  isIssueBranch,
  isRegularFileInside,
  isRuleId,
  normalizeRepoPath,
  oneLine,
  shortPath
} from "./values.js";

export interface GitConfig {
  /** Root of the only repository these operations may touch. */
  readonly targetRepoDir: string;
  /** The URL that the remote must have, for both fetch and push. */
  readonly remoteUrl: string;
  readonly remote?: string;
  readonly mainBranch?: string;
  /** Tracked or untracked folders that test runs rewrite. Default: coverage. */
  readonly generatedFolders?: readonly string[];
  readonly gitPath?: string;
  readonly timeoutMs?: number;
  readonly run?: CommandRunner;
}

export type GitFailureReason =
  | "invalid_request"
  | "wrong_repository"
  | "dirty_worktree"
  | "wrong_branch"
  | "extra_changes"
  | "no_change"
  | "target_missing"
  | "push_rejected"
  | "git_failed";

export interface GitFailure {
  readonly ok: false;
  readonly reason: GitFailureReason;
  readonly detail: string;
  /** Unexpected files, when that is the reason. */
  readonly files: readonly string[];
  readonly change: string;
}

export type GitResult<T> = ({ readonly ok: true; readonly change: string } & T) | GitFailure;

export interface StartedBranch {
  readonly branch: string;
  readonly headSha: string;
  /** True when the branch was already on the remote and was checked out from there. */
  readonly existing: boolean;
}

export interface CommitTarget {
  readonly issueKey: string;
  readonly ruleId: string;
  readonly filePath: string;
}

export interface GitOps {
  startBranch(issueKey: string): Promise<GitResult<StartedBranch>>;
  listChangedFiles(): Promise<GitResult<{ readonly files: readonly string[] }>>;
  checkOnlyTargetChanged(filePath: string): Promise<GitResult<{ readonly file: string }>>;
  commitTarget(target: CommitTarget): Promise<GitResult<{ readonly commitSha: string; readonly created: boolean }>>;
  pushBranch(
    issueKey: string,
    filePath: string
  ): Promise<GitResult<{ readonly branch: string; readonly commitSha: string; readonly pushed: boolean }>>;
  discardAttempt(issueKey: string): Promise<GitResult<{ readonly branch: string }>>;
  /** Puts the clone on an up to date main branch, ready for planning. */
  syncMain(): Promise<GitResult<{ readonly headSha: string }>>;
  /** Says what the uncommitted change to the file does, taken from its diff. */
  describeDiff(filePath: string): Promise<GitResult<{ readonly summary: string }>>;
}

class GitOperationError extends Error {
  readonly reason: GitFailureReason;
  readonly files: readonly string[];

  constructor(reason: GitFailureReason, message: string, files: readonly string[] = []) {
    super(message);
    this.name = "GitOperationError";
    this.reason = reason;
    this.files = files;
  }
}

interface Settings {
  readonly repoDir: string;
  readonly remoteUrl: string;
  readonly remote: string;
  readonly main: string;
  readonly remoteMain: string;
  readonly generated: readonly string[];
}

interface GitClient {
  readonly settings: Settings;
  attempt(args: readonly string[]): Promise<CommandResult>;
  output(args: readonly string[]): Promise<string>;
}

const defaultTimeoutMs = 120_000;
const redirectingVariables = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_NAMESPACE",
  "GIT_PREFIX"
]);

function gitEnvironment(): Environment {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !redirectingVariables.has(name.toUpperCase())
  );
  return { ...Object.fromEntries(inherited), GIT_TERMINAL_PROMPT: "0" };
}

function readSettings(config: GitConfig): Settings {
  const remote = config.remote ?? "origin";
  const main = config.mainBranch ?? "main";
  const generated = (config.generatedFolders ?? ["coverage"]).map((folder) =>
    normalizeRepoPath(folder.replace(/[\\/]$/, ""))
  );
  const isNameValid = [remote, main].every((name) => /^\w[\w./-]*$/.test(name));
  if (!path.isAbsolute(config.targetRepoDir) || config.remoteUrl === "" || !isNameValid) {
    throw new TypeError("Invalid git configuration");
  }
  if (isIssueBranch(main)) throw new TypeError("The main branch cannot be an issue branch");
  return {
    repoDir: config.targetRepoDir,
    remoteUrl: config.remoteUrl,
    remote,
    main,
    remoteMain: `refs/remotes/${remote}/${main}`,
    generated: generated.map((folder) => {
      if (folder === null) throw new TypeError("Invalid generated folder");
      return `${folder}/`;
    })
  };
}

function createClient(config: GitConfig): GitClient {
  const run = config.run ?? runCommand;
  const settings = readSettings(config);
  const attempt = (args: readonly string[]): Promise<CommandResult> =>
    run({
      executable: config.gitPath ?? "git",
      args: ["--literal-pathspecs", ...args],
      cwd: settings.repoDir,
      timeoutMs: config.timeoutMs ?? defaultTimeoutMs,
      env: gitEnvironment()
    });
  return {
    settings,
    attempt,
    async output(args: readonly string[]): Promise<string> {
      const result = await attempt(args);
      if (result.status === "ok" && !result.truncated) return result.stdout;
      const message = oneLine(redactSecrets(result.stderr));
      throw new GitOperationError("git_failed", `git ${args[0] ?? ""} ${result.status}: ${message}`);
    }
  };
}

function splitNul(text: string): string[] {
  return text.split("\0").filter((entry) => entry !== "");
}

async function isSameFolder(first: string, second: string): Promise<boolean> {
  try {
    return path.relative(await realpath(first), await realpath(second)) === "";
  } catch {
    return false;
  }
}

/** Refuses any folder or remote other than the configured ones. */
async function assertTargetRepository(git: GitClient): Promise<void> {
  const { repoDir, remote, remoteUrl } = git.settings;
  const root = await git.attempt(["rev-parse", "--show-toplevel"]);
  if (root.status !== "ok" || !(await isSameFolder(root.stdout.trim(), repoDir))) {
    throw new GitOperationError("wrong_repository", "The folder is not the root of the target repository");
  }
  const fetchUrls = await git.attempt(["remote", "get-url", "--all", remote]);
  const pushUrls = await git.attempt(["remote", "get-url", "--push", "--all", remote]);
  const isExpected = [fetchUrls, pushUrls].every(
    (result) => result.status === "ok" && result.stdout.trim() === remoteUrl
  );
  if (!isExpected) {
    throw new GitOperationError("wrong_repository", "The remote is not the configured target repository");
  }
}

function requireBranch(git: GitClient, issueKey: string): string {
  const branch = branchForIssue(issueKey);
  if (branch === null || branch === git.settings.main) {
    throw new GitOperationError("invalid_request", "The issue key is not valid");
  }
  return branch;
}

function requireTarget(git: GitClient, filePath: string): string {
  const target = normalizeRepoPath(filePath);
  if (target === null || isGenerated(git, target)) {
    throw new GitOperationError("invalid_request", "The target path is not valid");
  }
  return target;
}

async function currentBranch(git: GitClient): Promise<string | null> {
  const result = await git.attempt(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.status === "ok" ? result.stdout.trim() : null;
}

async function assertOnBranch(git: GitClient, branch: string): Promise<void> {
  if ((await currentBranch(git)) !== branch) {
    throw new GitOperationError("wrong_branch", "The issue branch is not checked out");
  }
}

async function headSha(git: GitClient): Promise<string> {
  return (await git.output(["rev-parse", "--verify", "HEAD"])).trim();
}

async function remoteSha(git: GitClient, branch: string): Promise<string | null> {
  const listing = await git.output(["ls-remote", git.settings.remote, `refs/heads/${branch}`]);
  return listing.split(/\s/)[0] || null;
}

async function changedFiles(git: GitClient): Promise<string[]> {
  const status = await git.output([
    "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"
  ]);
  return splitNul(status).map((entry) => entry.slice(3));
}

function isGenerated(git: GitClient, file: string): boolean {
  return git.settings.generated.some((folder) => file.startsWith(folder));
}

async function removeLocalChanges(git: GitClient): Promise<void> {
  await git.output(["reset", "--hard", "--quiet"]);
  await git.output(["clean", "-fd", "--quiet"]);
}

/** Only leftovers of an attempt or generated files may be removed. */
async function cleanLeftovers(git: GitClient): Promise<void> {
  const files = await changedFiles(git);
  if (files.length === 0) return;
  const branch = await currentBranch(git);
  const others = files.filter((file) => !isGenerated(git, file));
  if (others.length > 0 && (branch === null || !isIssueBranch(branch))) {
    throw new GitOperationError("dirty_worktree", "The target repository has unrelated local changes", others);
  }
  await removeLocalChanges(git);
}

async function fetchBranch(git: GitClient, branch: string): Promise<string> {
  const { remote } = git.settings;
  const tracking = `refs/remotes/${remote}/${branch}`;
  await git.output(["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${branch}:${tracking}`]);
  return tracking;
}

/** Files that the current branch changes compared with where it left main. */
async function committedFiles(git: GitClient): Promise<string[]> {
  const range = `${git.settings.remoteMain}...HEAD`;
  return splitNul(await git.output(["diff", "--name-only", "--no-renames", "-z", range]));
}

async function assertTargetOnly(git: GitClient, target: string): Promise<void> {
  const files = await changedFiles(git);
  const others = files.filter((file) => file !== target && !isGenerated(git, file));
  if (others.length > 0) {
    throw new GitOperationError("extra_changes", "Files other than the target changed", others);
  }
  if (!(await isRegularFileInside(git.settings.repoDir, target))) {
    throw new GitOperationError("target_missing", "The target is not a regular file in the repository");
  }
  if (!files.includes(target)) {
    throw new GitOperationError("no_change", "The target file did not change");
  }
}

async function assertCommittedTargetOnly(git: GitClient, target: string): Promise<void> {
  const files = await committedFiles(git);
  const others = files.filter((file) => file !== target);
  if (others.length > 0) {
    throw new GitOperationError("extra_changes", "The branch changes files other than the target", others);
  }
  if (files.length === 0) {
    throw new GitOperationError("no_change", "The branch does not change the target file");
  }
}

/** Stages the target alone. Returns false when git sees no content change. */
async function stageTarget(git: GitClient, target: string): Promise<boolean> {
  await git.output(["reset", "--quiet"]);
  await git.output(["add", "--", target]);
  const staged = splitNul(await git.output(["diff", "--cached", "--name-only", "--no-renames", "-z"]));
  const others = staged.filter((file) => file !== target);
  if (others.length > 0) {
    throw new GitOperationError("extra_changes", "Files other than the target were staged", others);
  }
  return staged.length > 0;
}

async function describeCommit(git: GitClient, target: CommitTarget): Promise<string> {
  const range = `${git.settings.remoteMain}...HEAD`;
  const stats = await git.output(["diff", "--numstat", "--no-renames", range, "--", target.filePath]);
  const [added = "0", removed = "0"] = stats.split("\t");
  return oneLine(
    `Changed ${shortPath(target.filePath)} for ${target.ruleId}: ${added} lines added, ${removed} removed.`
  );
}

async function startBranch(git: GitClient, issueKey: string): Promise<GitResult<StartedBranch>> {
  const branch = requireBranch(git, issueKey);
  await cleanLeftovers(git);
  await fetchBranch(git, git.settings.main);
  const existing = (await remoteSha(git, branch)) !== null;
  const startPoint = existing ? await fetchBranch(git, branch) : git.settings.remoteMain;
  await git.output(["checkout", "--quiet", "--no-track", "-B", branch, startPoint]);
  const source = existing ? "the pushed branch" : `updated ${git.settings.main}`;
  const change = oneLine(`Checked out ${branch} from ${source}.`);
  return { ok: true, branch, headSha: await headSha(git), existing, change };
}

async function commitTarget(
  git: GitClient,
  request: CommitTarget
): Promise<GitResult<{ readonly commitSha: string; readonly created: boolean }>> {
  const branch = requireBranch(git, request.issueKey);
  const filePath = requireTarget(git, request.filePath);
  if (!isRuleId(request.ruleId)) {
    throw new GitOperationError("invalid_request", "The rule id is not valid");
  }
  await assertOnBranch(git, branch);
  const pending = (await changedFiles(git)).some((file) => !isGenerated(git, file));
  if (pending) await assertTargetOnly(git, filePath);
  const created = pending && (await stageTarget(git, filePath));
  if (created) {
    const message = `Fix ${request.ruleId} in ${filePath}\n\nIssue: ${request.issueKey}`;
    await git.output(["commit", "--quiet", "-m", message]);
  }
  // Also covers a repeat after a crash, and hooks that add files to the commit.
  await assertCommittedTargetOnly(git, filePath);
  const change = await describeCommit(git, { ...request, filePath });
  return { ok: true, commitSha: await headSha(git), created, change };
}

async function pushBranch(
  git: GitClient,
  issueKey: string,
  filePath: string
): Promise<GitResult<{ readonly branch: string; readonly commitSha: string; readonly pushed: boolean }>> {
  const branch = requireBranch(git, issueKey);
  const target = requireTarget(git, filePath);
  await assertOnBranch(git, branch);
  await assertCommittedTargetOnly(git, target);
  const commitSha = await headSha(git);
  if ((await remoteSha(git, branch)) === commitSha) {
    return { ok: true, branch, commitSha, pushed: false, change: oneLine(`${branch} was already pushed.`) };
  }
  const ref = `refs/heads/${branch}`;
  const result = await git.attempt([
    "push", "--quiet", "--no-follow-tags", git.settings.remote, `${ref}:${ref}`
  ]);
  if (result.status !== "ok" && (await remoteSha(git, branch)) !== commitSha) {
    throw new GitOperationError("push_rejected", oneLine(redactSecrets(result.stderr)));
  }
  return { ok: true, branch, commitSha, pushed: true, change: oneLine(`Pushed ${branch}.`) };
}

async function discardAttempt(
  git: GitClient,
  issueKey: string
): Promise<GitResult<{ readonly branch: string }>> {
  const branch = requireBranch(git, issueKey);
  if ((await currentBranch(git)) === branch) {
    await removeLocalChanges(git);
    await git.output(["checkout", "--quiet", git.settings.main, "--"]);
  }
  const local = await git.attempt(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (local.status === "ok") await git.output(["branch", "--quiet", "-D", branch]);
  return { ok: true, branch, change: oneLine(`Discarded the local attempt on ${branch}.`) };
}

async function syncMain(git: GitClient): Promise<GitResult<{ readonly headSha: string }>> {
  const { main, remoteMain } = git.settings;
  await cleanLeftovers(git);
  await fetchBranch(git, main);
  await git.output(["checkout", "--quiet", "--no-track", "-B", main, remoteMain]);
  const change = oneLine(`Updated ${main} from the remote.`);
  return { ok: true, headSha: await headSha(git), change };
}

function quoteLines(lines: readonly string[]): string {
  const shown = lines.map((line) => line.trim()).filter((line) => line !== "");
  return shown.length === 0 ? "blank lines" : `"${shown.join(" | ")}"`;
}

/** Turns a zero-context diff into one sentence about the removed and added lines. */
export function summarizeDiff(filePath: string, diff: string): string {
  const lines = diff.split("\n");
  const body = lines.slice(lines.findIndex((line) => line.startsWith("@@")));
  const pick = (sign: string): string[] => body.filter((line) => line.startsWith(sign)).map((line) => line.slice(1));
  const removed = pick("-");
  const added = pick("+");
  const count = (items: readonly string[]): string => `${String(items.length)} line${items.length === 1 ? "" : "s"}`;
  const parts = [
    ...(removed.length > 0 ? [`removed ${count(removed)} ${quoteLines(removed)}`] : []),
    ...(added.length > 0 ? [`added ${count(added)} ${quoteLines(added)}`] : [])
  ];
  return oneLine(redactSecrets(`${shortPath(filePath)}: ${parts.join("; ")}`));
}

async function describeDiff(git: GitClient, filePath: string): Promise<GitResult<{ readonly summary: string }>> {
  const target = requireTarget(git, filePath);
  const diff = await git.output(["diff", "--unified=0", "--no-color", "--no-ext-diff", "HEAD", "--", target]);
  if (diff === "") throw new GitOperationError("no_change", "The target file did not change");
  const summary = summarizeDiff(target, diff);
  return { ok: true, summary, change: summary };
}

function toFailure(error: unknown): GitFailure {
  if (!(error instanceof GitOperationError)) throw error;
  return {
    ok: false,
    reason: error.reason,
    detail: error.message,
    files: error.files,
    change: `Git step stopped: ${error.reason}.`
  };
}

/** Every operation checks the repository first and is safe to repeat. */
export function createGitOps(config: GitConfig): GitOps {
  const git = createClient(config);

  async function guarded<T>(operation: () => Promise<GitResult<T>>): Promise<GitResult<T>> {
    try {
      await assertTargetRepository(git);
      return await operation();
    } catch (error) {
      return toFailure(error);
    }
  }

  return {
    startBranch: (issueKey) => guarded(() => startBranch(git, issueKey)),
    listChangedFiles: () =>
      guarded(async () => {
        const files = await changedFiles(git);
        return { ok: true, files, change: `Found ${String(files.length)} changed files.` };
      }),
    checkOnlyTargetChanged: (filePath) =>
      guarded(async () => {
        const file = requireTarget(git, filePath);
        await assertTargetOnly(git, file);
        return { ok: true, file, change: oneLine(`Only ${shortPath(file)} changed.`) };
      }),
    commitTarget: (target) => guarded(() => commitTarget(git, target)),
    pushBranch: (issueKey, filePath) => guarded(() => pushBranch(git, issueKey, filePath)),
    discardAttempt: (issueKey) => guarded(() => discardAttempt(git, issueKey)),
    syncMain: () => guarded(() => syncMain(git)),
    describeDiff: (filePath) => guarded(() => describeDiff(git, filePath))
  };
}
