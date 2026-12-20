// A pretend outside world for the agents. Git is real (a local bare remote). SonarQube,
// GitHub, Tirion and the target's test command are fakes that keep their state in files,
// so that it survives a killed process.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig, type NightConfig } from "../../src/agents/config.js";
import type { NightServices } from "../../src/agents/context.js";
import type { SonarClient, SonarIssue } from "../../src/sonar/client.js";
import { createGitOps } from "../../src/worker/gitOps.js";
import type { PullRequest, PullRequests } from "../../src/worker/pullRequests.js";
import type { TirionRunner } from "../../src/worker/tirionRunner.js";

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface WorldOptions {
  /** The first quality gate answer for each pull request is "failed". */
  readonly failFirstGate?: boolean;
  /** Called while the fake Tirion is "running", to kill the process mid-step. */
  readonly duringTirion?: () => Promise<void>;
  readonly costUsd?: number;
  /** The first markReady call fails, as when GitHub is down for a moment. */
  readonly failReadyOnce?: boolean;
  readonly today?: string;
}

export interface World {
  readonly dataDir: string;
  readonly repoDir: string;
  readonly config: NightConfig;
  readonly services: NightServices;
}

const files = ["src/alpha.ts", "src/beta.ts", "src/auth/login.ts"];

function issue(file: string): SonarIssue {
  const key = `ISSUE-${path.basename(file, ".ts")}`;
  return {
    key,
    rule: "typescript:S1128",
    type: "CODE_SMELL",
    severity: "MINOR",
    tags: ["unused"],
    impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }],
    component: file,
    line: 1,
    message: "Remove this unused import."
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Creates the remote and the worker's clone. Safe to call again after a restart. */
export async function prepareRepositories(root: string): Promise<{ remote: string; repoDir: string }> {
  const remote = path.join(root, "remote.git");
  const repoDir = path.join(root, "work", "target");
  if (existsSync(path.join(repoDir, ".git"))) return { remote, repoDir };
  const seed = path.join(root, "seed");
  await mkdir(path.join(seed, "src", "auth"), { recursive: true });
  for (const file of files) {
    await writeFile(path.join(seed, file), 'import { unused } from "./nowhere";\nexport const value = 1;\n');
  }
  await writeFile(path.join(seed, "package.json"), "{}\n");
  await writeFile(path.join(seed, "tsconfig.json"), "{}\n");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(seed, "init", "--quiet", "--initial-branch=main");
  git(seed, "add", ".");
  git(seed, "-c", "user.name=seed", "-c", "user.email=seed@example.test", "commit", "--quiet", "-m", "seed");
  git(seed, "push", "--quiet", remote, "main");
  await mkdir(path.dirname(repoDir), { recursive: true });
  git(root, "clone", "--quiet", "-c", "core.autocrlf=false", remote, repoDir);
  git(repoDir, "config", "user.name", "night-shift-test");
  git(repoDir, "config", "user.email", "night-shift@example.test");
  return { remote, repoDir };
}

async function readJsonLines<T>(file: string): Promise<T[]> {
  if (!existsSync(file)) return [];
  const text = await readFile(file, "utf8");
  return text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as T);
}

export async function fakePullRequests(root: string): Promise<PullRequest[]> {
  const latest = new Map<number, PullRequest>();
  for (const pr of await readJsonLines<PullRequest>(path.join(root, "github.jsonl"))) latest.set(pr.number, pr);
  return [...latest.values()];
}

export async function saveFakePullRequest(root: string, pr: PullRequest): Promise<void> {
  await appendFile(path.join(root, "github.jsonl"), `${JSON.stringify(pr)}\n`);
}

function fakeGithub(root: string, options: WorldOptions): PullRequests {
  const find = async (branch: string): Promise<PullRequest | null> =>
    (await fakePullRequests(root)).find((pr) => pr.branch === branch) ?? null;
  const byNumber = async (number: number): Promise<PullRequest> => {
    const pr = (await fakePullRequests(root)).find((candidate) => candidate.number === number);
    if (pr === undefined) throw new Error(`No pull request ${String(number)}`);
    return pr;
  };
  const update = async (number: number, patch: Partial<PullRequest>): ReturnType<PullRequests["markReady"]> => {
    const pullRequest = { ...(await byNumber(number)), ...patch };
    await saveFakePullRequest(root, pullRequest);
    return { ok: true, pullRequest, change: "updated" };
  };
  return {
    findForIssue: async (key) => ({ ok: true, pullRequest: await find(`night-shift/${key}`), change: "looked" }),
    createDraft: async (request): ReturnType<PullRequests["createDraft"]> => {
      const branch = `night-shift/${request.issueKey}`;
      const existing = await find(branch);
      if (existing !== null) return { ok: true, pullRequest: existing, created: false, change: "found" };
      const number = (await fakePullRequests(root)).length + 1;
      const url = `https://github.test/pull/${String(number)}`;
      const pullRequest: PullRequest = { number, url, state: "OPEN", isDraft: true, branch, labels: [] };
      await saveFakePullRequest(root, pullRequest);
      return { ok: true, pullRequest, created: true, change: "opened" };
    },
    markReady: async (number): ReturnType<PullRequests["markReady"]> => {
      const marker = path.join(root, "ready-failed");
      if (options.failReadyOnce === true && !existsSync(marker)) {
        await writeFile(marker, "");
        return { ok: false, reason: "gh_failed", detail: "HTTP 502", change: "Pull request step stopped." };
      }
      return update(number, { isDraft: false });
    },
    addNeedsHumanLabel: (number) => update(number, { labels: ["needs-human"] })
  };
}

function fakeSonar(root: string, options: WorldOptions): SonarClient {
  const asked = new Set<string>();
  return {
    fetchOpenIssues: () => Promise.resolve(files.map(issue)),
    getGateStatus: () => Promise.resolve("pending"),
    verifyIssue: () => Promise.resolve("resolved"),
    getRuleName: () => Promise.resolve("Unnecessary imports should be removed"),
    getPullRequestAnalysis: async (_project, number): ReturnType<SonarClient["getPullRequestAnalysis"]> => {
      const pr = (await fakePullRequests(root)).find((candidate) => candidate.number === number);
      if (pr === undefined) return null;
      const commitSha = git(path.join(root, "remote.git"), "rev-parse", `refs/heads/${pr.branch}`);
      const first = !asked.has(pr.branch) && !existsSync(path.join(root, `gated-${String(number)}`));
      asked.add(pr.branch);
      await writeFile(path.join(root, `gated-${String(number)}`), "");
      return { commitSha, gate: options.failFirstGate === true && first ? "failed" : "passed" };
    }
  };
}

/** Removes the unused import, or on a retry adds a comment, as a second commit would. */
function fakeTirion(root: string, options: WorldOptions): TirionRunner {
  return {
    fixFile: async (request): ReturnType<TirionRunner["fixFile"]> => {
      await appendFile(path.join(root, "tirion-calls.log"), `${request.filePath}\n`);
      await options.duringTirion?.();
      const target = path.join(request.repoDir, request.filePath);
      const text = await readFile(target, "utf8");
      const fixed = text.startsWith("import ") ? text.slice(text.indexOf("\n") + 1) : `${text}// second try\n`;
      await writeFile(target, fixed);
      return { ok: true, tokens: 1000, costUsd: options.costUsd ?? 0.01, change: "Fake Tirion run completed." };
    }
  };
}

export async function createWorld(root: string, options: WorldOptions = {}): Promise<World> {
  const { remote, repoDir } = await prepareRepositories(root);
  const config = await loadConfig(path.join(projectDir, "config", "night.json"));
  const services: NightServices = {
    sonar: fakeSonar(root, options),
    git: createGitOps({ targetRepoDir: repoDir, remoteUrl: remote }),
    prs: fakeGithub(root, options),
    tirion: fakeTirion(root, options),
    runTests: async () => {
      await mkdir(path.join(repoDir, "coverage"), { recursive: true });
      const lcov = files.slice(0, 2).map((file) => `SF:${file}\nDA:2,1\nend_of_record\n`).join("");
      await writeFile(path.join(repoDir, "coverage", "lcov.info"), lcov);
      return { ok: true, outputTail: "", change: "Fake test command passed." };
    },
    sleep: () => Promise.resolve(),
    now: () => new Date(`${options.today ?? "2026-01-02"}T01:00:00.000Z`)
  };
  return { dataDir: root, repoDir, config, services };
}
