import path from "node:path";
import { mkdir, open, readFile, rename } from "node:fs/promises";

import {
  DEFAULT_STRIKE_LIMIT,
  isInFlight,
  transition,
  type Bucket,
  type Job,
  type JobState,
  type StrikeLimit
} from "./jobState.js";

/** Fields a caller may set. Key, state and attempts change only through transitions. */
export type JobPatch = Partial<Omit<Job, "issueKey" | "state" | "attempts">>;

export interface JobStore {
  all(): readonly Job[];
  /** In-flight jobs, in queue order. After a restart, finish these first. */
  resumable(): readonly Job[];
  /** Jobs in pr_opened. Check each on a later run: once merged and fixed on main, verify it. */
  awaitingConfirmation(): readonly Job[];
  /** The first queued job, or null. Throws while any job is in flight. */
  claimNext(): Job | null;
  /**
   * Moves a job and saves the queue. A failure (to queued or quarantined) needs
   * patch.lastFailureReason and adds the attempt itself.
   */
  apply(
    issueKey: string,
    to: JobState,
    patch?: JobPatch,
    strikeLimit?: StrikeLimit
  ): Promise<void>;
  /** Saves the draft PR's URL. Allowed once, from tests_passed onwards. */
  recordPrOpened(issueKey: string, prUrl: string): Promise<void>;
  /** Adds jobs with unknown keys; known jobs stay as saved. */
  add(seed: readonly Job[]): Promise<void>;
  counts(): Readonly<Record<JobState, number>>;
}

const queueFileName = "queue.json";

function queuePath(dir: string): string {
  return path.join(dir, queueFileName);
}

type ErrnoLike = { code: string };

function isErrno(value: unknown): value is ErrnoLike {
  if (value === null || typeof value !== "object") return false;
  if (!isRecord(value)) return false;
  const code = value.code;
  return typeof code === "string";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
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
  if (typeof value !== "number" || !Number.isFinite(value)) {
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
  assertUniqueKeys(value);
}

/** Throws when two items share an issue key. */
export function assertUniqueKeys(items: ReadonlyArray<{ readonly issueKey: string }>): void {
  const seen = new Set<string>();
  for (const { issueKey } of items) {
    if (seen.has(issueKey)) {
      throw new Error(`Duplicate issue key: ${issueKey}`);
    }
    seen.add(issueKey);
  }
}

/** Returns a function that runs tasks one at a time, in call order. */
export function createSerializer(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = tail.then(task);
    tail = run.catch(() => undefined);
    return run;
  };
}

async function writeAll(handle: Awaited<ReturnType<typeof open>>, data: Buffer): Promise<void> {
  let offset = 0;
  while (offset < data.length) {
    const result = await handle.write(data, offset, data.length - offset);
    const bytesWritten = typeof result === "number" ? result : result.bytesWritten;
    if (bytesWritten === 0) {
      throw new Error("Failed to write file");
    }
    offset += bytesWritten;
  }
}

const lockedCodes = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Windows refuses a rename while a scanner or indexer has the file open, so wait and try again. */
export async function renameWhenFree(from: string, to: string, move: typeof rename = rename): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await move(from, to);
      return;
    } catch (error) {
      if (attempt >= 10 || !isErrno(error) || !lockedCodes.has(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 50));
    }
  }
}

/** Replaces a JSON file so that a crash leaves either the old or the new content. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  const data = Buffer.from(JSON.stringify(value), "utf8");

  const handle = await open(tmp, "w");
  try {
    await writeAll(handle, data);
    await handle.sync();
  } finally {
    await handle.close();
  }

  await renameWhenFree(tmp, file);
}

/** Parsed content of a JSON file, or undefined when the file does not exist. */
export async function readJsonIfPresent(file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isErrno(err) && err.code === "ENOENT") return undefined;
    throw err;
  }
  return JSON.parse(text);
}

/** Opens the queue in dir. Seed jobs with unknown keys are added; known jobs stay as saved. */
export async function loadOrCreate(dir: string, seed: readonly Job[]): Promise<JobStore> {
  assertIsJobList(seed);
  await mkdir(dir, { recursive: true });

  const file = queuePath(dir);
  const saved = await readJsonIfPresent(file);
  const known: unknown = saved === undefined ? [] : saved;
  assertIsJobList(known);

  const knownKeys = new Set(known.map((j) => j.issueKey));
  const added = seed.filter((j) => !knownKeys.has(j.issueKey));
  const jobs = [...known, ...added];
  if (saved === undefined || added.length > 0) {
    await writeJsonAtomic(file, jobs);
  }

  return makeJobStore(file, jobs);
}

function patchOrBase<T>(patchValue: T | undefined, baseValue: T): T {
  return patchValue === undefined ? baseValue : patchValue;
}

function mergeJob(base: Job, patch: JobPatch): Job {
  return Object.freeze({
    issueKey: base.issueKey,
    ruleId: patchOrBase(patch.ruleId, base.ruleId),
    bucket: patchOrBase(patch.bucket, base.bucket),
    filePath: patchOrBase(patch.filePath, base.filePath),
    state: base.state,
    attempts: base.attempts,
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

function findJob(jobs: readonly Job[], issueKey: string): Job {
  const job = jobs.find((j) => j.issueKey === issueKey);
  if (!job) {
    throw new Error(`Unknown issue key: ${issueKey}`);
  }
  return job;
}

function replaceJob(jobs: readonly Job[], job: Job): readonly Job[] {
  return jobs.map((j) => (j.issueKey === job.issueKey ? job : j));
}

const protectedFields = ["issueKey", "state", "attempts"] as const;

const prRecordingStates: ReadonlySet<JobState> = new Set<JobState>([
  "tests_passed",
  "gate_pending",
  "gate_passed",
  "pr_opened",
  "verified"
]);

function assertPatchAllowed(job: Job, to: JobState, patch: JobPatch): void {
  for (const field of protectedFields) {
    if (Reflect.get(patch, field) !== undefined) {
      throw new Error(`A patch cannot set ${field}`);
    }
  }
  const { prUrl } = patch;
  if (prUrl === undefined || prUrl === job.prUrl) return;
  assertNewPrUrl(job, to, prUrl);
}

function assertNewPrUrl(job: Job, state: JobState, prUrl: string | null): void {
  if (job.prUrl !== null) {
    throw new Error(`PR already exists for key: ${job.issueKey}`);
  }
  if (!prRecordingStates.has(state)) {
    throw new Error(`A PR can be recorded from tests_passed onwards, not in ${state}`);
  }
  if (prUrl === "") {
    throw new Error("PR URL must not be empty");
  }
}

function applyJob(
  jobs: readonly Job[],
  issueKey: string,
  to: JobState,
  patch: JobPatch,
  strikeLimit: StrikeLimit
): readonly Job[] {
  const job = findJob(jobs, issueKey);
  assertPatchAllowed(job, to, patch);

  const result = transition(mergeJob(job, patch), to, {
    strikeLimit,
    failureReason: patch.lastFailureReason ?? null
  });
  if (!result.ok) {
    throw new Error(result.reason);
  }

  assertIsJob(result.job);
  return replaceJob(jobs, result.job);
}

function recordPrOpenedJob(
  jobs: readonly Job[],
  issueKey: string,
  prUrl: string
): readonly Job[] {
  const job = findJob(jobs, issueKey);
  assertNewPrUrl(job, job.state, prUrl);
  return replaceJob(jobs, Object.freeze({ ...job, prUrl }));
}

/** Keeps every known job as it is and appends the ones with new keys. */
function withNewJobs(known: readonly Job[], seed: readonly Job[]): readonly Job[] {
  assertIsJobList(seed);
  const keys = new Set(known.map((job) => job.issueKey));
  return [...known, ...seed.filter((job) => !keys.has(job.issueKey))];
}

function makeJobStore(file: string, initialJobs: readonly Job[]): JobStore {
  let jobs = initialJobs;
  const serialize = createSerializer();

  // Each change is computed from the latest jobs, and kept only once it is on disk.
  const save = (change: (current: readonly Job[]) => readonly Job[]): Promise<void> =>
    serialize(async () => {
      const next = change(jobs);
      await writeJsonAtomic(file, next);
      jobs = next;
    });

  const resumable = (): readonly Job[] => jobs.filter((j) => isInFlight(j.state));

  return {
    all: () => jobs,
    resumable,
    awaitingConfirmation: () => jobs.filter((j) => j.state === "pr_opened"),

    claimNext(): Job | null {
      const unfinished = resumable();
      if (unfinished.length > 0) {
        const keys = unfinished.map((j) => j.issueKey).join(", ");
        throw new Error(`Finish in-flight jobs before claiming another: ${keys}`);
      }
      return jobs.find((j) => j.state === "queued") ?? null;
    },

    apply(
      issueKey: string,
      to: JobState,
      patch: JobPatch = {},
      strikeLimit: StrikeLimit = DEFAULT_STRIKE_LIMIT
    ): Promise<void> {
      return save((current) => applyJob(current, issueKey, to, patch, strikeLimit));
    },

    recordPrOpened(issueKey: string, prUrl: string): Promise<void> {
      return save((current) => recordPrOpenedJob(current, issueKey, prUrl));
    },

    add: (seed: readonly Job[]): Promise<void> => save((current) => withNewJobs(current, seed)),

    counts(): Readonly<Record<JobState, number>> {
      return countsJobs(jobs);
    }
  };
}
