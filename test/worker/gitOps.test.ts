import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createGitOps, type GitConfig, type GitOps } from "../../src/worker/gitOps.js";
import { runCommand, type CommandRequest } from "../../src/worker/process.js";
import { git, removeTempFolders, tempFolder, writeFiles } from "./support.js";

const issueKey = "AZ-key_1";
const branch = `night-shift/${issueKey}`;
const target = { issueKey, ruleId: "typescript:S1128", filePath: "src/a.ts" };

let repo: string;
let remote: string;
let requests: CommandRequest[];
let ops: GitOps;

function makeOps(changes: Partial<GitConfig> = {}): GitOps {
  return createGitOps({
    targetRepoDir: repo,
    remoteUrl: remote,
    run: (request) => {
      requests.push(request);
      return runCommand(request);
    },
    ...changes
  });
}

async function setIdentity(folder: string): Promise<void> {
  await git(folder, "config", "user.name", "Test");
  await git(folder, "config", "user.email", "test@example.test");
  await git(folder, "config", "core.autocrlf", "false");
  await git(folder, "config", "commit.gpgsign", "false");
}

beforeEach(async () => {
  const root = await tempFolder();
  remote = path.join(root, "remote.git");
  repo = path.join(root, "repo");
  requests = [];
  await git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  await git(root, "clone", "--quiet", remote, repo);
  await setIdentity(repo);
  await git(repo, "checkout", "--quiet", "-B", "main");
  await writeFiles(repo, {
    "src/a.ts": "one\ntwo\n", "src/b.ts": "b\n", "coverage/lcov.info": "old\n", ".gitignore": "node_modules\n"
  });
  await git(repo, "add", ".");
  await git(repo, "commit", "--quiet", "-m", "start");
  await git(repo, "push", "--quiet", "origin", "main");
  ops = makeOps();
}, 60_000);

afterEach(removeTempFolders, 60_000);

describe("starting and publishing a change", { timeout: 120_000 }, () => {
  it("commits only the target, pushes the branch and repeats safely", async () => {
    expect(await ops.startBranch(issueKey)).toMatchObject({ ok: true, branch, existing: false });
    await writeFiles(repo, { "src/a.ts": "one\n", "coverage/lcov.info": "new\n", "coverage/extra.html": "x" });
    await git(repo, "add", "coverage");
    expect(await ops.checkOnlyTargetChanged("src/a.ts")).toMatchObject({ ok: true, file: "src/a.ts" });

    const first = await ops.commitTarget(target);
    expect(first).toMatchObject({
      ok: true, created: true, change: "Changed src/a.ts for typescript:S1128: 0 lines added, 1 removed."
    });
    expect(await git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("src/a.ts");
    const sha = await git(repo, "rev-parse", "HEAD");
    expect(await ops.commitTarget(target)).toMatchObject({ ok: true, created: false, commitSha: sha });

    expect(await ops.pushBranch(issueKey, "src/a.ts")).toMatchObject({ ok: true, pushed: true, commitSha: sha });
    expect(await ops.pushBranch(issueKey, "src/a.ts")).toMatchObject({ ok: true, pushed: false });
    expect(await git(remote, "rev-parse", branch)).toBe(sha);
    expect(await git(remote, "log", "--format=%s", "main")).toBe("start");
    const pushes = requests.filter((request) => request.args.includes("push"));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.args.join(" ")).not.toMatch(/force|\+|:refs\/heads\/main/);

    expect(await ops.startBranch(issueKey)).toMatchObject({ ok: true, existing: true, headSha: sha });
  });

  it("starts from the updated remote main", async () => {
    const other = path.join(await tempFolder(), "other");
    await git(repo, "clone", "--quiet", remote, other);
    await setIdentity(other);
    await writeFiles(other, { "src/new.ts": "new\n" });
    await git(other, "add", ".");
    await git(other, "commit", "--quiet", "-m", "newer");
    await git(other, "push", "--quiet", "origin", "main");
    const result = await ops.startBranch(issueKey);
    expect(result).toMatchObject({ ok: true, headSha: await git(other, "rev-parse", "HEAD") });
  });

});

describe("target file checks", { timeout: 120_000 }, () => {
  it("fails when another file changed, including a new one", async () => {
    await ops.startBranch(issueKey);
    await writeFiles(repo, { "src/a.ts": "x\n", "src/b.ts": "x\n", "src/new file.ts": "x\n" });
    const expected = { ok: false, reason: "extra_changes", files: ["src/b.ts", "src/new file.ts"] };
    expect(await ops.checkOnlyTargetChanged("src/a.ts")).toMatchObject(expected);
    expect(await ops.commitTarget(target)).toMatchObject(expected);
    const changed = await ops.listChangedFiles();
    expect(changed).toMatchObject({ ok: true, files: ["src/a.ts", "src/b.ts", "src/new file.ts"] });
  });

  it("refuses to push a branch with a commit that touches another file", async () => {
    await ops.startBranch(issueKey);
    await writeFiles(repo, { "src/a.ts": "x\n", "src/b.ts": "x\n" });
    await git(repo, "commit", "--quiet", "-am", "both");
    expect(await ops.pushBranch(issueKey, "src/a.ts")).toMatchObject({
      ok: false, reason: "extra_changes", files: ["src/b.ts"]
    });
    expect(await git(remote, "branch", "--list", branch)).toBe("");
  });

  it("reports an unchanged or deleted target", async () => {
    await ops.startBranch(issueKey);
    expect(await ops.commitTarget(target)).toMatchObject({ ok: false, reason: "no_change" });
    expect(await ops.checkOnlyTargetChanged("src/a.ts")).toMatchObject({ reason: "no_change" });
    await git(repo, "rm", "--quiet", "src/a.ts");
    expect(await ops.commitTarget(target)).toMatchObject({ ok: false, reason: "target_missing" });
  });

});

describe("cleaning up attempts", { timeout: 120_000 }, () => {
  it("discards a failed attempt and can repeat that", async () => {
    await ops.startBranch(issueKey);
    await writeFiles(repo, { "src/a.ts": "x\n", "junk.txt": "x", "coverage/lcov.info": "new\n" });
    expect(await ops.discardAttempt(issueKey)).toMatchObject({ ok: true, branch });
    expect(await ops.discardAttempt(issueKey)).toMatchObject({ ok: true });
    expect(await git(repo, "status", "--porcelain")).toBe("");
    expect(await git(repo, "branch", "--format=%(refname:short)")).toBe("main");
  });

  it("recovers from leftovers of an interrupted attempt", async () => {
    await ops.startBranch(issueKey);
    await writeFiles(repo, { "src/b.ts": "half done", "junk.txt": "x" });
    expect(await ops.startBranch("OTHER")).toMatchObject({ ok: true, branch: "night-shift/OTHER" });
    expect(await git(repo, "status", "--porcelain")).toBe("");
  });

  it("drops generated files on main but keeps other local work", async () => {
    await writeFiles(repo, { "coverage/lcov.info": "new\n" });
    expect(await ops.startBranch(issueKey)).toMatchObject({ ok: true });
    await ops.discardAttempt(issueKey);
    await writeFiles(repo, { "src/b.ts": "local work" });
    expect(await ops.startBranch(issueKey)).toMatchObject({
      ok: false, reason: "dirty_worktree", files: ["src/b.ts"]
    });
    expect(await readFile(path.join(repo, "src/b.ts"), "utf8")).toBe("local work");
  });

});

describe("refusals", { timeout: 120_000 }, () => {
  it("reports a rejected push instead of forcing it", async () => {
    await ops.startBranch(issueKey);
    await writeFiles(repo, { "src/a.ts": "x\n" });
    await ops.commitTarget(target);
    await git(repo, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    const theirs = await git(remote, "rev-parse", branch);
    await git(repo, "commit", "--quiet", "--amend", "-m", "different");
    expect(await ops.pushBranch(issueKey, "src/a.ts")).toMatchObject({ ok: false, reason: "push_rejected" });
    expect(await git(remote, "rev-parse", branch)).toBe(theirs);
  });

  it("refuses other repositories and remotes", async () => {
    const subfolder = makeOps({ targetRepoDir: path.join(repo, "src") });
    const otherRemote = makeOps({ remoteUrl: "https://example.test/other.git" });
    for (const wrong of [subfolder, otherRemote]) {
      expect(await wrong.discardAttempt(issueKey)).toMatchObject({ ok: false, reason: "wrong_repository" });
    }
    await git(repo, "remote", "set-url", "--push", "origin", "https://example.test/other.git");
    expect(await ops.pushBranch(issueKey, "src/a.ts")).toMatchObject({ reason: "wrong_repository" });
  });

  it("refuses unsafe input, the wrong branch and pushing main", async () => {
    expect(await ops.startBranch("../main")).toMatchObject({ reason: "invalid_request" });
    expect(await ops.pushBranch("x:main", "src/a.ts")).toMatchObject({ reason: "invalid_request" });
    expect(await ops.checkOnlyTargetChanged("../x")).toMatchObject({ reason: "invalid_request" });
    expect(await ops.commitTarget({ ...target, ruleId: "a b" })).toMatchObject({ reason: "invalid_request" });
    expect(await ops.pushBranch(issueKey, "src/a.ts")).toMatchObject({ reason: "wrong_branch" });
    expect(() => makeOps({ mainBranch: "night-shift/x" })).toThrow(TypeError);
    expect(() => makeOps({ targetRepoDir: "relative" })).toThrow(TypeError);
    expect(() => makeOps({ generatedFolders: ["../x"] })).toThrow(TypeError);
  });
});
