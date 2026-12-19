import path from "node:path";
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";

import { transition, type Bucket, type Job, type JobState } from "./jobState.js";

export interface JobStore {
  all(): readonly Job[];
  claimNext(): Job | null;
  apply(issueKey: string, to: JobState, patch?: Partial<Job>): Promise<void>;
  recordPrOpened(issueKey: string, prUrl: string): Promise<void>;
  counts(): Readonly<Record<JobState, number>>;
}

const queueFileName = "queue.json";
const queueTmpSuffix = ".tmp";

function queuePath(dir: string): string {
  return path.join(dir, queueFileName);
}

function queueTmpPath(dir: string): string {
  return queuePath(dir) + queueTmpSuffix;
}

type ErrnoLike = { code: string };

function isErrno(value: unknown): value is ErrnoLike {
  if (value === null || typeof value !== "object") return false;
  if (!isRecord(value)) return false;
  const code = value.code;
  return typeof code === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function assertString(value: unknown, field: string): string {
  if (!isString(value)) {
    throw new Error(`Invalid Job: ${field}`);
  }
  return value;
}

function assertNullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (!isString(value)) {
    throw new Error(`Invalid Job: ${field}`);
  }
  return value;
}

function assertStringUnion(value: unknown, field: string, allowed: Set<string>): string {
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new Error(`Invalid Job: ${field}`);
  }
  return value;
}

function assertNumber(value: unknown, field: string): number {
  if (typeof value !== "number") {
    throw new Error(`Invalid Job: ${field}`);
  }
  return value;
}

const jobStates: JobState[] = [
  "queued",
  "claimed",
  "patched",
  "tests_passed",
  "gate_pending",
  "gate_passed",
  "verified",
  "pr_opened",
  "done",
  "quarantined",
  "deferred"
];

const jobStateStrings = new Set<string>(jobStates);


const bucketValues: readonly Bucket[] = ["AUTO", "PROPOSE", "REFUSE"];
const bucketStrings = new Set<string>(bucketValues);


function assertIsJob(value: unknown): asserts value is Job {
  if (!isRecord(value)) {
    throw new Error("Invalid Job");
  }

  const issueKey = assertString(value.issueKey, "issueKey");
  const ruleId = assertString(value.ruleId, "ruleId");

  assertStringUnion(value.bucket, "bucket", bucketStrings);
  assertString(value.filePath, "filePath");
  assertStringUnion(value.state, "state", jobStateStrings);
  assertNumber(value.attempts, "attempts");
  assertNullableString(value.lastFailureReason, "lastFailureReason");
  assertNullableString(value.branch, "branch");
  assertNullableString(value.commitSha, "commitSha");
  assertNullableString(value.prUrl, "prUrl");
  assertNumber(value.costUsd, "costUsd");

  if (issueKey.length === 0 || ruleId.length === 0) {
    throw new Error("Invalid Job");
  }
}

function assertIsJobList(value: unknown): asserts value is readonly Job[] {
  if (!Array.isArray(value)) throw new Error("Invalid job queue");
  for (const item of value) {
    assertIsJob(item);
  }
}

async function writeAll(handle: Awaited<ReturnType<typeof open>>, data: Buffer): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const result = await handle.write(data, offset, data.length - offset);
    const bytesWritten = typeof result === "number" ? result : result.bytesWritten;
    if (bytesWritten === 0) {
      throw new Error("Failed to write queue.json");
    }
    offset += bytesWritten;
  }
}

async function atomicWriteQueue(dir: string, jobs: readonly Job[]): Promise<void> {
  const file = queuePath(dir);
  const tmp = queueTmpPath(dir);

  const data = Buffer.from(JSON.stringify(jobs), "utf8");

  const handle = await open(tmp, "w");
  try {
    await writeAll(handle, data);
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    await rename(tmp, file);
  } catch (err) {
    if (isErrno(err) && (err.code === "EEXIST" || err.code === "EPERM" || err.code === "ENOTEMPTY")) {
      await rm(file, { force: true });
      await rename(tmp, file);
      return;
    }
    throw err;
  }
}

async function readQueue(dir: string): Promise<readonly Job[]> {
  const file = queuePath(dir);

  const text = await readFile(file, "utf8");
  const parsed: unknown = JSON.parse(text);
  assertIsJobList(parsed);

  return parsed;
}

export async function loadOrCreate(dir: string, seed: readonly Job[]): Promise<JobStore> {
  await mkdir(dir, { recursive: true });

  const file = queuePath(dir);

  let jobs: readonly Job[];
  try {
    await stat(file);
    jobs = await readQueue(dir);
  } catch (err) {
    if (isErrno(err) && err.code === "ENOENT") {
      jobs = seed;
      await atomicWriteQueue(dir, jobs);
    } else {
      throw err;
    }
  }

  return makeJobStore(dir, jobs);
}

function patchOrBase<T>(patchValue: T | undefined, baseValue: T): T {
  return patchValue === undefined ? baseValue : patchValue;
}

function mergeJob(base: Job, patch: Partial<Job>): Job {
  return Object.freeze({
    issueKey: patchOrBase(patch.issueKey, base.issueKey),
    ruleId: patchOrBase(patch.ruleId, base.ruleId),
    bucket: patchOrBase(patch.bucket, base.bucket),
    filePath: patchOrBase(patch.filePath, base.filePath),
    state: base.state,
    attempts: patchOrBase(patch.attempts, base.attempts),
    lastFailureReason: patchOrBase(patch.lastFailureReason, base.lastFailureReason),
    branch: patchOrBase(patch.branch, base.branch),
    commitSha: patchOrBase(patch.commitSha, base.commitSha),
    prUrl: patchOrBase(patch.prUrl, base.prUrl),
    costUsd: patchOrBase(patch.costUsd, base.costUsd)
  });
}

function countsJobs(jobs: readonly Job[]): Readonly<Record<JobState, number>> {
  const counts: Record<JobState, number> = {
    queued: 0,
    claimed: 0,
    patched: 0,
    tests_passed: 0,
    gate_pending: 0,
    gate_passed: 0,
    verified: 0,
    pr_opened: 0,
    done: 0,
    quarantined: 0,
    deferred: 0
  };

  for (const j of jobs) {
    counts[j.state] += 1;
  }

  return counts;
}

function applyJob(
  jobs: readonly Job[],
  issueKey: string,
  to: JobState,
  patch: Partial<Job>
): readonly Job[] {
  const job = jobs.find((j) => j.issueKey === issueKey);
  if (!job) {
    throw new Error(`Unknown issue key: ${issueKey}`);
  }

  const result = transition(job, to);
  if (!result.ok) {
    throw new Error(result.reason);
  }

  const merged = mergeJob(result.job, patch);
  return jobs.map((j) => (j.issueKey === issueKey ? merged : j));
}

function recordPrOpenedJob(
  jobs: readonly Job[],
  issueKey: string,
  prUrl: string
): readonly Job[] {
  const job = jobs.find((j) => j.issueKey === issueKey);
  if (!job) {
    throw new Error(`Unknown issue key: ${issueKey}`);
  }

  if (job.prUrl !== null) {
    throw new Error(`PR already exists for key: ${issueKey}`);
  }

  const merged: Job = Object.freeze({
    ...job,
    prUrl
  });

  return jobs.map((j) => (j.issueKey === issueKey ? merged : j));
}

function makeJobStore(dir: string, initialJobs: readonly Job[]): JobStore {
  let jobs = initialJobs;

  return {
    all(): readonly Job[] {
      return jobs;
    },

    claimNext(): Job | null {
      return jobs.find((j) => j.state === "queued") ?? null;
    },

    async apply(issueKey: string, to: JobState, patch?: Partial<Job>): Promise<void> {
      const patchObj: Partial<Job> = patch ?? {};
      jobs = applyJob(jobs, issueKey, to, patchObj);
      await atomicWriteQueue(dir, jobs);
    },

    async recordPrOpened(issueKey: string, prUrl: string): Promise<void> {
      jobs = recordPrOpenedJob(jobs, issueKey, prUrl);
      await atomicWriteQueue(dir, jobs);
    },

    counts(): Readonly<Record<JobState, number>> {
      return countsJobs(jobs);
    }
  };
}
