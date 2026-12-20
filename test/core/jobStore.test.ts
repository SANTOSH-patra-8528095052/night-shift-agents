import { afterEach, beforeEach, expect, it } from "vitest";

import path from "node:path";
import { promises as fs } from "node:fs";
import os from "node:os";

import { type Job, type JobState } from "../../src/core/jobState.js";
import { loadOrCreate } from "../../src/core/jobStore.js";

const URL_1 = "https://example.test/pr/1";
const URL_2 = "https://example.test/pr/2";

let dir = "";
let queuePath = "";

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "night-shift-job-store-"));
  queuePath = path.join(dir, "queue.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function makeJob(issueKey: string, state: JobState = "queued", overrides?: Partial<Job>): Job {
  return {
    issueKey,
    ruleId: "rule-1",
    bucket: "AUTO",
    filePath: "src/index.ts",
    state,
    attempts: 0,
    lastFailureReason: null,
    branch: null,
    commitSha: null,
    prUrl: null,
    costUsd: 0.1,
    ...overrides
  };
}

async function onDisk(): Promise<readonly Job[]> {
  return (await loadOrCreate(dir, [])).all();
}

it("the first load writes the seed", async () => {
  const seed = [makeJob("ISSUE-1"), makeJob("ISSUE-2")];
  const store = await loadOrCreate(dir, seed);

  expect(store.all()).toStrictEqual(seed);
  expect(await onDisk()).toStrictEqual(seed);
});

it("a later load adds new issues and leaves known jobs as they are", async () => {
  const known = [
    makeJob("ISSUE-1", "gate_pending", { attempts: 1, branch: "b" }),
    makeJob("ISSUE-2", "done", { prUrl: URL_1 })
  ];
  await loadOrCreate(dir, known);

  const merged = await loadOrCreate(dir, [makeJob("ISSUE-3"), makeJob("ISSUE-1"), makeJob("ISSUE-2")]);

  expect(merged.all()).toStrictEqual([...known, makeJob("ISSUE-3")]);
  expect(await onDisk()).toStrictEqual(merged.all());
});

it("duplicate keys are rejected in a seed and in the queue file", async () => {
  const twice = [makeJob("ISSUE-1"), makeJob("ISSUE-1")];
  await expect(loadOrCreate(dir, twice)).rejects.toThrow(/Duplicate issue key: ISSUE-1/);
  expect(await fs.readdir(dir)).toStrictEqual([]);

  await fs.writeFile(queuePath, JSON.stringify(twice), "utf8");
  await expect(loadOrCreate(dir, [])).rejects.toThrow(/Duplicate issue key: ISSUE-1/);
});

it("apply persists the new state and the patch", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1")]);
  await store.apply("ISSUE-1", "claimed", { branch: "b", commitSha: "abc123" });

  expect(await onDisk()).toStrictEqual([
    makeJob("ISSUE-1", "claimed", { branch: "b", commitSha: "abc123" })
  ]);
});

it("overlapping writes are all kept, in memory and on disk", async () => {
  const keys = Array.from({ length: 10 }, (_, i) => `ISSUE-${String(i)}`);
  const store = await loadOrCreate(dir, keys.map((key) => makeJob(key)));

  await Promise.all(keys.map((key) => store.apply(key, "claimed")));

  expect(store.counts().claimed).toBe(10);
  expect(await onDisk()).toStrictEqual(store.all());
});

it("a rejected write does not block the next one", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1")]);

  const [bad, good] = await Promise.allSettled([
    store.apply("ISSUE-1", "verified"),
    store.apply("ISSUE-1", "claimed")
  ]);

  expect([bad.status, good.status]).toStrictEqual(["rejected", "fulfilled"]);
  expect((await onDisk())[0]?.state).toBe("claimed");
});

it("an illegal transition or unknown key throws and leaves the file unchanged", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1")]);
  const before = await fs.readFile(queuePath, "utf8");

  await expect(store.apply("ISSUE-1", "gate_passed")).rejects.toThrow(/illegal transition/);
  await expect(store.apply("ISSUE-9", "claimed")).rejects.toThrow(/Unknown issue key/);
  await expect(store.recordPrOpened("ISSUE-9", URL_1)).rejects.toThrow(/Unknown issue key/);
  expect(await fs.readFile(queuePath, "utf8")).toBe(before);
});

it("failed persistence leaves memory and queue.json unchanged", async () => {
  const seed = [makeJob("ISSUE-1")];
  const store = await loadOrCreate(dir, seed);
  await fs.mkdir(`${queuePath}.tmp`);

  await expect(store.apply("ISSUE-1", "claimed")).rejects.toThrow();

  expect(store.all()).toStrictEqual(seed);
  expect(JSON.parse(await fs.readFile(queuePath, "utf8"))).toStrictEqual(seed);
});

it("claimNext returns the first queued job, then null", async () => {
  const store = await loadOrCreate(dir, [
    makeJob("ISSUE-1", "quarantined"),
    makeJob("ISSUE-2"),
    makeJob("ISSUE-3")
  ]);

  expect(store.claimNext()?.issueKey).toBe("ISSUE-2");
  await store.apply("ISSUE-2", "deferred");
  expect(store.claimNext()?.issueKey).toBe("ISSUE-3");
  await store.apply("ISSUE-3", "deferred");
  expect(store.claimNext()).toBeNull();
});

it("after a restart in-flight jobs are resumable and block claimNext until finished", async () => {
  await loadOrCreate(dir, [
    makeJob("ISSUE-1", "done", { prUrl: URL_1 }),
    makeJob("ISSUE-2", "patched"),
    makeJob("ISSUE-3", "verified", { prUrl: URL_2 }),
    makeJob("ISSUE-4")
  ]);
  const store = await loadOrCreate(dir, []);

  expect(store.resumable().map((j) => j.issueKey)).toStrictEqual(["ISSUE-2", "ISSUE-3"]);
  expect(() => store.claimNext()).toThrow(/ISSUE-2, ISSUE-3/);

  await store.apply("ISSUE-2", "deferred");
  await store.apply("ISSUE-3", "done");
  expect(store.resumable()).toStrictEqual([]);
  expect(store.claimNext()?.issueKey).toBe("ISSUE-4");
});

it("jobs awaiting a merge are listed, do not block new work, and can be confirmed later", async () => {
  await loadOrCreate(dir, [
    makeJob("ISSUE-1", "gate_passed", { prUrl: URL_1 }),
    makeJob("ISSUE-2")
  ]);
  const store = await loadOrCreate(dir, []);
  expect(store.awaitingConfirmation()).toStrictEqual([]);
  await store.apply("ISSUE-1", "pr_opened");

  const later = await loadOrCreate(dir, []);
  expect(later.awaitingConfirmation().map((j) => j.issueKey)).toStrictEqual(["ISSUE-1"]);
  expect(later.resumable()).toStrictEqual([]);
  expect(later.claimNext()?.issueKey).toBe("ISSUE-2");
  await expect(later.apply("ISSUE-1", "deferred")).rejects.toThrow(/illegal transition/);

  await later.apply("ISSUE-1", "verified");
  expect(later.awaitingConfirmation()).toStrictEqual([]);
  expect(later.resumable().map((j) => j.issueKey)).toStrictEqual(["ISSUE-1"]);
  await later.apply("ISSUE-1", "done");
  expect(later.counts().done).toBe(1);
});

it("a failure is requeued with its reason, then quarantined at the strike limit", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1", "patched")]);

  await expect(store.apply("ISSUE-1", "queued")).rejects.toThrow(/failure reason/);
  await store.apply("ISSUE-1", "queued", { lastFailureReason: "tests failed" });
  expect((await onDisk())[0]).toMatchObject({ attempts: 1, lastFailureReason: "tests failed" });

  await store.apply("ISSUE-1", "claimed");
  await store.apply("ISSUE-1", "quarantined", { lastFailureReason: "gate failed" });
  expect((await onDisk())[0]).toMatchObject({
    state: "quarantined",
    attempts: 2,
    lastFailureReason: "gate failed"
  });
});

it("apply honours the strike limit it is given", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1", "patched")]);
  const patch = { lastFailureReason: "tests failed" };

  await expect(store.apply("ISSUE-1", "quarantined", patch, 3)).rejects.toThrow(/strike limit/);
  await store.apply("ISSUE-1", "quarantined", patch, 1);
  expect(store.counts().quarantined).toBe(1);
});

it.each<[string, Partial<Job>]>([
  ["issueKey", { issueKey: "ISSUE-2" }],
  ["state", { state: "done" }],
  ["attempts", { attempts: 0 }]
])("a patch cannot set %s", async (field, patch) => {
  const seed = [makeJob("ISSUE-1")];
  const store = await loadOrCreate(dir, seed);

  await expect(store.apply("ISSUE-1", "claimed", patch)).rejects.toThrow(field);
  expect(store.all()).toStrictEqual(seed);
});

it("a patch that would make the queue unreadable is rejected", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1")]);

  await expect(store.apply("ISSUE-1", "claimed", { costUsd: Number.NaN })).rejects.toThrow(/costUsd/);
  expect(await onDisk()).toStrictEqual(store.all());
});

it("a recorded PR URL cannot be changed or cleared", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1", "tests_passed")]);
  await store.recordPrOpened("ISSUE-1", URL_1);

  for (const prUrl of [URL_2, null]) {
    await expect(store.apply("ISSUE-1", "gate_pending", { prUrl })).rejects.toThrow(
      /PR already exists/
    );
  }
  await expect(store.recordPrOpened("ISSUE-1", URL_2)).rejects.toThrow(/PR already exists/);

  const reloaded = await loadOrCreate(dir, []);
  await expect(reloaded.recordPrOpened("ISSUE-1", URL_2)).rejects.toThrow(/PR already exists/);
  expect(reloaded.all()[0]?.prUrl).toBe(URL_1);
});

it("a PR URL can be recorded from tests_passed onwards, not before", async () => {
  const early: JobState[] = ["queued", "claimed", "patched"];
  const open: JobState[] = ["tests_passed", "gate_pending", "gate_passed", "pr_opened", "verified"];
  const store = await loadOrCreate(dir, [...early, ...open].map((s) => makeJob(s, s)));

  for (const key of early) {
    await expect(store.recordPrOpened(key, URL_1)).rejects.toThrow(/tests_passed/);
  }
  for (const key of open) {
    await store.recordPrOpened(key, URL_1);
  }

  expect(store.all().map((j) => j.prUrl !== null)).toStrictEqual(
    [...early.map(() => false), ...open.map(() => true)]
  );
});

it("apply follows the same PR timing, and an empty URL is refused", async () => {
  const store = await loadOrCreate(dir, [makeJob("ISSUE-1", "claimed")]);

  await expect(store.apply("ISSUE-1", "patched", { prUrl: URL_1 })).rejects.toThrow(/tests_passed/);
  await store.apply("ISSUE-1", "patched");
  await expect(store.apply("ISSUE-1", "tests_passed", { prUrl: "" })).rejects.toThrow(/empty/);
  await store.apply("ISSUE-1", "tests_passed", { prUrl: URL_1 });
  expect(store.all()[0]?.prUrl).toBe(URL_1);
});

it("a job cannot reach pr_opened or done without a PR URL", async () => {
  const store = await loadOrCreate(dir, [
    makeJob("ISSUE-1", "verified"),
    makeJob("ISSUE-2", "gate_passed")
  ]);

  await expect(store.apply("ISSUE-2", "pr_opened")).rejects.toThrow(/prUrl/);
  await expect(store.apply("ISSUE-1", "done")).rejects.toThrow(/prUrl/);
  await store.recordPrOpened("ISSUE-1", URL_1);
  await store.apply("ISSUE-1", "done");
  expect(store.counts().done).toBe(1);
});

it("a stale queue.json.tmp is ignored", async () => {
  const queue = [makeJob("ISSUE-1")];
  await fs.writeFile(queuePath, JSON.stringify(queue), "utf8");
  await fs.writeFile(`${queuePath}.tmp`, JSON.stringify([makeJob("ISSUE-2")]), "utf8");

  expect(await onDisk()).toStrictEqual(queue);
});

it.each(["not json", "{}", "[null]", '[{"issueKey":"ISSUE-1"}]'])(
  "a damaged queue stops the run instead of being replaced: %s",
  async (text) => {
    await fs.writeFile(queuePath, text, "utf8");

    await expect(loadOrCreate(dir, [makeJob("ISSUE-1")])).rejects.toThrow();
    expect(await fs.readFile(queuePath, "utf8")).toBe(text);
  }
);
