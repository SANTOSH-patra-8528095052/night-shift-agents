import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireLock, runNight, type NightOptions } from "../../src/agents/night.js";
import { openBudget } from "../../src/core/budget.js";
import { openEventLog } from "../../src/core/eventLog.js";
import { loadOrCreate } from "../../src/core/jobStore.js";
import { writeReport } from "../../src/report/write.js";
import { removeTempFolders, tempFolder } from "../worker/support.js";
import { createWorld, fakePullRequests, projectDir, saveFakePullRequest, type World, type WorldOptions } from "./world.js";

let root: string;

beforeEach(async () => {
  root = await tempFolder();
}, 60_000);
afterEach(removeTempFolders, 60_000);

async function night(world: World, changes: Partial<NightOptions> = {}): Promise<string> {
  const { runDir } = await runNight({
    ...world, projectDir, mode: "balanced", hours: 0, everyMinutes: 30, ...changes
  });
  return runDir;
}

async function events(runDir: string): Promise<{ action: string; issueKey: string | null; change: string | null; result: string }[]> {
  return (await openEventLog(runDir).read()).events;
}

async function start(options: WorldOptions = {}): Promise<World> {
  return createWorld(root, options);
}

describe("a full night", { timeout: 120_000 }, () => {
  it("fixes what is safe, refuses the rest, and keeps one PR per issue", async () => {
    const runDir = await night(await start());
    const log = await events(runDir);
    const prs = await fakePullRequests(root);

    expect(prs.map((pr) => pr.branch)).toEqual(["night-shift/ISSUE-alpha", "night-shift/ISSUE-beta"]);
    expect(prs.every((pr) => !pr.isDraft)).toBe(true);
    const refused = log.find((event) => event.action === "triage issue" && event.result === "refused");
    expect(refused?.issueKey).toBe("ISSUE-login");
    const patch = log.find((event) => event.action === "patch file");
    expect(patch?.change).toBe('src/alpha.ts: removed 1 line "import { unused } from "./nowhere";"');
    expect(log.filter((event) => event.action === "skip issue")).toHaveLength(0);
  });

  it("opens nothing new on the next night and skips issues already in the ledger", async () => {
    await night(await start());
    const runDir = await night(await start({ today: "2026-01-03" }));

    expect(await fakePullRequests(root)).toHaveLength(2);
    const skipped = (await events(runDir)).filter((event) => event.action === "skip issue");
    expect(skipped.map((event) => event.issueKey).sort()).toEqual(["ISSUE-alpha", "ISSUE-beta"]);
  });

  it("writes a plain report from the event log alone", async () => {
    const runDir = await night(await start());
    const html = await readFile(await writeReport(runDir), "utf8");

    expect(html).toContain("Fix awaiting confirmation");
    expect(html).toContain("Refused");
    expect(html).toMatch(/S-\d\d/);
  });
});

describe("continuing a stopped run", { timeout: 120_000 }, () => {
  it("gives a stopped single pass a time window when it is continued with --hours", async () => {
    const pointerFile = path.join(root, "state", "current-run.json");
    await mkdir(path.dirname(pointerFile), { recursive: true });
    const stopped = { runId: "2026-01-02", deadline: "2026-01-02T01:00:00.000Z", finished: false };
    await writeFile(pointerFile, JSON.stringify(stopped));

    // Waiting longer than the window ends the run after one pass, as the test clock stands still.
    const runDir = await night(await start(), { hours: 6, everyMinutes: 400 });

    // It was stopped before its first step, so the log starts the run instead of resuming it.
    expect((await events(runDir))[0]?.action).toBe("start run");
    expect(JSON.parse(await readFile(pointerFile, "utf8"))).toMatchObject({
      runId: "2026-01-02", hours: 6, deadline: "2026-01-02T07:00:00.000Z", finished: true
    });
  });
});

describe("continuing under another mode", { timeout: 120_000 }, () => {
  it("takes up what the old mode set aside, and keeps the same run and wallet", async () => {
    const world = await start();
    const { thrifty } = world.config.modes;
    const tight = { ...world.config, modes: { ...world.config.modes, thrifty: { ...thrifty, maxFileTokens: 1 } } };
    const first = await night({ ...world, config: tight }, { mode: "thrifty" });
    expect(await fakePullRequests(root)).toHaveLength(0);

    const pointerFile = path.join(root, "state", "current-run.json");
    const pointer = JSON.parse(await readFile(pointerFile, "utf8")) as Record<string, unknown>;
    await writeFile(pointerFile, JSON.stringify({ ...pointer, finished: false }));
    const second = await night(world, { mode: "balanced", modeChosen: true });

    expect(second).toBe(first);
    expect(await fakePullRequests(root)).toHaveLength(2);
    const log = await events(second);
    expect(log.filter((event) => event.action === "requeue job")).toHaveLength(2);
    expect(log.find((event) => event.action === "resume run")?.change).toContain("mode balanced (was thrifty)");
    const html = await readFile(await writeReport(second), "utf8");
    expect(html).toContain("Fix awaiting confirmation");
  });
});

describe("a failed gate", { timeout: 120_000 }, () => {
  it("adds a commit to the same PR and never force-pushes", async () => {
    const world = await start({ failFirstGate: true });
    const runDir = await night(world);
    const log = await events(runDir);

    expect(await fakePullRequests(root)).toHaveLength(2);
    expect(log.some((event) => event.action === "fail attempt" && event.change?.includes("quality gate failed"))).toBe(true);
    const remote = path.join(root, "remote.git");
    const commits = execFileSync("git", ["rev-list", "--count", "main..night-shift/ISSUE-alpha"], { cwd: remote, encoding: "utf8" });
    expect(Number(commits)).toBe(2);
  });

  it("quarantines the issue at the strike limit and leaves its PR for a person", async () => {
    const runDir = await night(await start({ failFirstGate: true }), { mode: "thrifty" });

    const log = await events(runDir);
    expect(log.some((event) => event.action === "quarantine job")).toBe(true);
  });
});

describe("the budget", { timeout: 120_000 }, () => {
  it("defers a job whose estimate does not fit and does not call it a failure", async () => {
    const world = await start();
    const tiny = { ...world.config, modes: { ...world.config.modes, balanced: { ...world.config.modes.balanced, capUsd: 0.01 } } };
    const runDir = await night({ ...world, config: tiny });

    const log = await events(runDir);
    expect(log.filter((event) => event.action === "defer job" && event.result === "deferred")).toHaveLength(2);
    expect(log.some((event) => event.action === "fail attempt")).toBe(false);
    expect(await fakePullRequests(root)).toHaveLength(0);
  });

  it("drops one mode at 80% of the cap and saves it", async () => {
    const world = await start({ costUsd: 4.2 });
    const runDir = await night(world);

    const log = await events(runDir);
    expect(log.find((event) => event.action === "downshift mode")?.change).toContain("from balanced to thrifty");
    const saved = JSON.parse(await readFile(path.join(runDir, "budget.json"), "utf8")) as { mode: string; capUsd: number };
    expect(saved).toMatchObject({ mode: "thrifty", capUsd: 5 });
    const again = await openBudget(path.join(runDir, "budget.json"), "overdrive", world.config.modes);
    expect(again.state().mode).toBe("thrifty");
  });
});

describe("a broken tool", { timeout: 120_000 }, () => {
  it("defers without a strike, then finishes the same draft PR on the next run", async () => {
    const first = await night(await start({ failReadyOnce: true }));
    const log = await events(first);
    expect(log.some((event) => event.action === "defer job" && event.change?.includes("not the fix's fault"))).toBe(true);
    expect(log.some((event) => event.action === "fail attempt" || event.action === "quarantine job")).toBe(false);

    const second = await night(await start({ failReadyOnce: true }));

    expect(path.basename(second)).toBe(`${path.basename(first)}-2`);
    const prs = await fakePullRequests(root);
    expect(prs).toHaveLength(2);
    expect(prs.every((pr) => !pr.isDraft)).toBe(true);
    expect((await events(second)).filter((event) => event.action === "mark ready")).toHaveLength(1);
  });
});

describe("later nights", { timeout: 120_000 }, () => {
  it("confirms a merged fix and lists a PR closed without merging", async () => {
    const first = await night(await start());
    const [alpha, beta] = await fakePullRequests(root);
    if (alpha === undefined || beta === undefined) throw new Error("expected two PRs");
    await saveFakePullRequest(root, { ...alpha, state: "MERGED" });
    await saveFakePullRequest(root, { ...beta, state: "CLOSED" });

    const second = await night(await start({ today: "2026-01-03" }));

    const confirmed = (await events(second)).filter((event) => event.action === "confirm fix");
    expect(confirmed.map((event) => event.issueKey)).toEqual(["ISSUE-alpha"]);
    const closed = (await events(second)).filter((event) => event.action === "report closed pr");
    expect(closed.map((event) => event.issueKey)).toEqual(["ISSUE-beta"]);
    const queue = await loadOrCreate(first, []);
    expect(queue.all().find((job) => job.issueKey === "ISSUE-alpha")?.state).toBe("done");
    expect(queue.all().find((job) => job.issueKey === "ISSUE-beta")?.state).toBe("pr_opened");
  });
});

describe("only one worker at a time", () => {
  it("refuses a second lock while the first process is alive", async () => {
    const file = path.join(root, "state", "night.lock");
    const release = await acquireLock(file);

    await expect(acquireLock(file)).rejects.toThrow(/Only one worker/);
    await release();
    await (await acquireLock(file))();
  });

  it("replaces a lock left by a process that is gone", async () => {
    const file = path.join(root, "state", "night.lock");
    await (await acquireLock(file))();
    await writeFile(file, "999999999");

    const release = await acquireLock(file);
    expect(await readFile(file, "utf8")).toBe(String(process.pid));
    await release();
  });
});
