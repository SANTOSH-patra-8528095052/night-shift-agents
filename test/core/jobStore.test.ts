import { expect, it } from "vitest";

import path from "node:path";
import { promises as fs } from "node:fs";
import os from "node:os";

import { type Bucket, type Job, type JobState } from "../../src/core/jobState.js";
import { loadOrCreate } from "../../src/core/jobStore.js";

function makeJob(issueKey: string, state: JobState, attempts: number): Job {
  const job: Job = {
    issueKey,
    ruleId: "rule-1",
    bucket: "AUTO" satisfies Bucket,
    filePath: "src/index.ts",
    state,
    attempts,
    lastFailureReason: null,
    branch: null,
    commitSha: null,
    prUrl: null,
    costUsd: 0.1
  };

  return job;
}

async function withTempDir(testFn: (dir: string) => Promise<void>): Promise<void> {
  const dir = path.join(
    os.tmpdir(),
    `night-shift-job-store-${String(Date.now())}-${Math.random().toString(16).slice(2)}`
  );
  await fs.mkdir(dir, { recursive: true });

  try {
    await testFn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

it("loadOrCreate with a seed writes the file; second loadOrCreate returns the first queue", async () => {
  await withTempDir(async (dir) => {
    const seed1: readonly Job[] = [
      makeJob("ISSUE-1", "queued", 0),
      makeJob("ISSUE-2", "queued", 0)
    ];

    const seed2: readonly Job[] = [makeJob("ISSUE-3", "queued", 0)];

    const store1 = await loadOrCreate(dir, seed1);
    expect(store1.all()).toStrictEqual(seed1);

    const store2 = await loadOrCreate(dir, seed2);
    expect(store2.all()).toStrictEqual(seed1);
  });
});

it("apply persists: reload from the same directory and confirm the new state", async () => {
  await withTempDir(async (dir) => {
    const seed: readonly Job[] = [makeJob("ISSUE-1", "queued", 0)];
    const store = await loadOrCreate(dir, seed);

    await store.apply("ISSUE-1", "claimed", {
      branch: "feature/login",
      commitSha: "abc123"
    });

    const store2 = await loadOrCreate(dir, seed);
    expect(store2.all()).toHaveLength(1);

    const all = store2.all();
    const job = all[0];
    if (!job) throw new Error("Expected a job");

    expect(job).toMatchObject({
      issueKey: "ISSUE-1",
      state: "claimed",
      branch: "feature/login",
      commitSha: "abc123"
    });
  });
});

it("apply with an illegal transition throws and the on-disk file is unchanged", async () => {
  await withTempDir(async (dir) => {
    const seed: readonly Job[] = [makeJob("ISSUE-1", "queued", 0)];
    const store = await loadOrCreate(dir, seed);

    const queuePath = path.join(dir, "queue.json");
    const before = await fs.readFile(queuePath, "utf8");

    await expect(store.apply("ISSUE-1", "gate_passed")).rejects.toThrow();

    const after = await fs.readFile(queuePath, "utf8");
    expect(after).toBe(before);
  });
});

it("failed persistence leaves in-memory state and queue.json unchanged", async () => {
  await withTempDir(async (dir) => {
    const seed: readonly Job[] = [makeJob("ISSUE-1", "queued", 0)];
    const store = await loadOrCreate(dir, seed);

    const queuePath = path.join(dir, "queue.json");
    const before = await fs.readFile(queuePath, "utf8");

    const tmpPath = path.join(dir, "queue.json.tmp");
    await fs.mkdir(tmpPath, { recursive: true });

    await expect(store.apply("ISSUE-1", "claimed")).rejects.toThrow();

    const after = await fs.readFile(queuePath, "utf8");
    expect(after).toBe(before);

    const all = store.all();
    expect(all).toHaveLength(1);
    const job = all[0];
    if (!job) throw new Error("Expected a job");
    expect(job.state).toBe("queued");
  });
});

it("claimNext returns queued jobs in order, then null when none remain", async () => {
  await withTempDir(async (dir) => {
    const seed: readonly Job[] = [
      makeJob("ISSUE-1", "queued", 0),
      makeJob("ISSUE-2", "queued", 0),
      makeJob("ISSUE-3", "claimed", 0)
    ];

    const store = await loadOrCreate(dir, seed);

    const first = store.claimNext();
    expect(first?.issueKey).toBe("ISSUE-1");
    if (first) {
      await store.apply(first.issueKey, "claimed");
    }

    const second = store.claimNext();
    expect(second?.issueKey).toBe("ISSUE-2");
    if (second) {
      await store.apply(second.issueKey, "claimed");
    }

    const third = store.claimNext();
    expect(third).toBeNull();
  });
});

it("recordPrOpened twice for one key throws on the second call", async () => {
  await withTempDir(async (dir) => {
    const seed: readonly Job[] = [makeJob("ISSUE-1", "claimed", 0)];
    const store = await loadOrCreate(dir, seed);

    await store.recordPrOpened("ISSUE-1", "https://example.test/pr/1");

    await expect(
      store.recordPrOpened("ISSUE-1", "https://example.test/pr/1b")
    ).rejects.toThrow(/PR already exists/i);

    const all = store.all();
    expect(all).toHaveLength(1);
    const job = all[0];
    if (!job) throw new Error("Expected a job");

    expect(job.prUrl).toBe("https://example.test/pr/1");
  });
});

it("recordPrOpened, reload, then recordPrOpened again still throws", async () => {
  await withTempDir(async (dir) => {
    const seed: readonly Job[] = [makeJob("ISSUE-1", "claimed", 0)];
    const store1 = await loadOrCreate(dir, seed);

    await store1.recordPrOpened("ISSUE-1", "https://example.test/pr/1");

    const store2 = await loadOrCreate(dir, seed);
    await expect(
      store2.recordPrOpened("ISSUE-1", "https://example.test/pr/1b")
    ).rejects.toThrow(/PR already exists/i);

    const all = store2.all();
    expect(all).toHaveLength(1);
    const job = all[0];
    if (!job) throw new Error("Expected a job");

    expect(job.prUrl).toBe("https://example.test/pr/1");
  });
});

it("leave a stale queue.json.tmp alongside queue.json; loadOrCreate reads queue.json", async () => {
  await withTempDir(async (dir) => {
    const seedQueue: readonly Job[] = [makeJob("ISSUE-1", "queued", 0)];
    const queuePath = path.join(dir, "queue.json");
    const tmpPath = path.join(dir, "queue.json.tmp");

    await fs.writeFile(queuePath, JSON.stringify(seedQueue), "utf8");
    await fs.writeFile(
      tmpPath,
      JSON.stringify([makeJob("ISSUE-2", "queued", 0)]),
      "utf8"
    );

    const store = await loadOrCreate(dir, [makeJob("ISSUE-3", "queued", 0)]);
    expect(store.all()).toStrictEqual(seedQueue);
  });
});
