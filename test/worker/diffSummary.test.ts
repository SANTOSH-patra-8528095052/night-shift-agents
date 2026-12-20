import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { createGitOps, summarizeDiff } from "../../src/worker/gitOps.js";
import { git, removeTempFolders, tempFolder, writeFiles } from "./support.js";

afterEach(removeTempFolders, 60_000);

const hunk = (body: string): string => `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,1 @@\n${body}`;

describe("summarizing a diff", () => {
  it("says what was removed, added or replaced", () => {
    expect(summarizeDiff("src/a.ts", hunk("-import x;\n"))).toBe('src/a.ts: removed 1 line "import x;"');
    expect(summarizeDiff("src/a.ts", hunk("+const y = 1;\n"))).toBe('src/a.ts: added 1 line "const y = 1;"');
    expect(summarizeDiff("src/a.ts", hunk("-let a = 1;\n-let b = 2;\n+const a = 1;\n"))).toBe(
      'src/a.ts: removed 2 lines "let a = 1; | let b = 2;"; added 1 line "const a = 1;"'
    );
  });

  it("stays on one line within the limit and hides secrets", () => {
    const long = summarizeDiff("src/a.ts", hunk(`-${"x".repeat(500)}\n`));
    expect(long.length).toBeLessThanOrEqual(200);
    expect(summarizeDiff("f.ts", hunk("-const t = 'ghp_abcdefghijklmnopqrstuvwxyz0123';\n"))).toContain("[redacted]");
    expect(summarizeDiff("f.ts", hunk("-\n"))).toContain("blank lines");
  });
});

describe("describing a real change and syncing main", { timeout: 120_000 }, () => {
  it("reads the diff of the working tree and refuses when nothing changed", async () => {
    const root = await tempFolder();
    const remote = path.join(root, "remote.git");
    const repo = path.join(root, "repo");
    await git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
    await git(root, "clone", "--quiet", remote, repo);
    await git(repo, "config", "user.name", "T");
    await git(repo, "config", "user.email", "t@example.test");
    await git(repo, "checkout", "--quiet", "-B", "main");
    await writeFiles(repo, { "src/a.ts": "import x;\ncode\n" });
    await git(repo, "add", ".");
    await git(repo, "commit", "--quiet", "-m", "start");
    await git(repo, "push", "--quiet", "origin", "main");
    const ops = createGitOps({ targetRepoDir: repo, remoteUrl: remote });

    expect(await ops.describeDiff("src/a.ts")).toMatchObject({ ok: false, reason: "no_change" });
    await writeFiles(repo, { "src/a.ts": "code\n" });
    expect(await ops.describeDiff("src/a.ts")).toMatchObject({ ok: true, summary: 'src/a.ts: removed 1 line "import x;"' });
    expect(await ops.describeDiff("../x")).toMatchObject({ ok: false, reason: "invalid_request" });

    expect(await ops.syncMain()).toMatchObject({ ok: false, reason: "dirty_worktree" });
    await writeFiles(repo, { "src/a.ts": "import x;\ncode\n" });
    expect(await ops.syncMain()).toMatchObject({ ok: true });
  });
});
