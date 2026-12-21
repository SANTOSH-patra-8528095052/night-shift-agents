import { existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import { loadAdapter } from "../core/adapter.js";
import { openBudget, type ModeName } from "../core/budget.js";
import { openEventLog } from "../core/eventLog.js";
import { isRecord, loadOrCreate, readJsonIfPresent, writeJsonAtomic } from "../core/jobStore.js";
import { openPrLedger } from "../core/prLedger.js";
import type { NightConfig } from "./config.js";
import { findJob, pullRequestNumber, record, runDirFor, type NightContext, type NightServices } from "./context.js";
import { createAgents, loadAgentFiles, type Agents } from "./omega.js";
import { hasFinishedPr } from "./planner.js";

export interface NightOptions {
  readonly config: NightConfig;
  readonly services: NightServices;
  /** This project: agent files and adapters. */
  readonly projectDir: string;
  /** Holds runs/, state/ and work/. */
  readonly dataDir: string;
  readonly repoDir: string;
  readonly mode: ModeName;
  /** True when the person named the mode, so a stopped run continues under it. */
  readonly modeChosen?: boolean;
  /** Zero means one pass over the queue. */
  readonly hours: number;
  readonly everyMinutes: number;
  readonly crashPoint?: (name: string) => Promise<void>;
}

interface RunPointer {
  readonly runId: string;
  readonly deadline: string;
  readonly finished: boolean;
  /** The time window asked for; zero for a single pass. */
  readonly hours: number;
}

export interface NightResult {
  readonly runId: string;
  readonly runDir: string;
  readonly resumed: boolean;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** Only one worker at a time: the lock names the running process. */
export async function acquireLock(file: string): Promise<() => Promise<void>> {
  await mkdir(path.dirname(file), { recursive: true });
  if (existsSync(file)) {
    const owner = Number(await readFile(file, "utf8"));
    if (Number.isSafeInteger(owner) && owner > 0 && isAlive(owner)) {
      throw new Error(`Another night shift is running (process ${String(owner)}). Only one worker is allowed.`);
    }
    await rm(file, { force: true });
  }
  const handle = await open(file, "wx");
  try {
    await handle.writeFile(String(process.pid));
  } finally {
    await handle.close();
  }
  return (): Promise<void> => rm(file, { force: true });
}

function parsePointer(value: unknown): RunPointer | null {
  if (!isRecord(value)) return null;
  const { runId, deadline, finished } = value;
  if (typeof runId !== "string" || typeof deadline !== "string" || typeof finished !== "boolean") return null;
  return { runId, deadline, finished, hours: typeof value.hours === "number" ? value.hours : 0 };
}

/** Today's date, or date-2, date-3 and so on when an earlier run that day already finished. */
function freshRunId(options: NightOptions, date: string): string {
  let runId = date;
  for (let n = 2; existsSync(runDirFor(options.dataDir, runId)); n += 1) runId = `${date}-${String(n)}`;
  return runId;
}

/** Continues the unfinished run, or starts today's. */
async function choosePointer(options: NightOptions, file: string): Promise<{ pointer: RunPointer; resumed: boolean }> {
  const saved = parsePointer(await readJsonIfPresent(file));
  const now = options.services.now();
  const deadline = new Date(now.getTime() + options.hours * 3_600_000).toISOString();
  if (saved !== null && !saved.finished) {
    // A stopped single pass has no time window of its own, so a timed command gives it one.
    if (options.hours === 0 || saved.hours > 0) return { pointer: saved, resumed: true };
    const timed = { ...saved, deadline, hours: options.hours };
    await writeJsonAtomic(file, timed);
    return { pointer: timed, resumed: true };
  }
  const pointer = { runId: freshRunId(options, now.toISOString().slice(0, 10)), deadline, finished: false, hours: options.hours };
  await writeJsonAtomic(file, pointer);
  return { pointer, resumed: false };
}

async function openContext(options: NightOptions, runId: string): Promise<NightContext> {
  const runDir = runDirFor(options.dataDir, runId);
  const store = await loadOrCreate(runDir, []);
  await mkdir(path.join(runDir, "checkpoints"), { recursive: true });
  return {
    config: options.config,
    services: options.services,
    paths: {
      dataDir: options.dataDir,
      adaptersDir: path.join(options.projectDir, "adapters"),
      repoDir: options.repoDir
    },
    runId,
    runDir,
    adapter: await loadAdapter(path.join(options.projectDir, "adapters"), options.repoDir),
    store,
    ledger: await openPrLedger(path.join(options.dataDir, "state", "pr-ledger.json")),
    log: openEventLog(runDir),
    budget: await openBudget(path.join(runDir, "budget.json"), options.mode, options.config.modes, options.modeChosen),
    crashPoint: options.crashPoint ?? ((): Promise<void> => Promise.resolve())
  };
}

/** A crash between creating a PR and saving its URL leaves a reservation to look up. */
async function settleLedger(context: NightContext): Promise<void> {
  for (const { issueKey } of context.ledger.unresolved()) {
    const found = await context.services.prs.findForIssue(issueKey);
    if (found.ok && found.pullRequest !== null) await context.ledger.recordUrl(issueKey, found.pullRequest.url);
  }
}

/** A fix counts only once its PR is merged and the rescan of main no longer has the issue. */
async function confirmNight(context: NightContext, runId: string): Promise<void> {
  const store = runId === context.runId ? context.store : await loadOrCreate(runDirFor(context.paths.dataDir, runId), []);
  for (const job of store.awaitingConfirmation()) {
    const found = await context.services.prs.findForIssue(job.issueKey);
    const merged = found.ok && found.pullRequest?.state === "MERGED";
    if (!merged || (await context.services.sonar.verifyIssue(job.issueKey)) !== "resolved") continue;
    await store.apply(job.issueKey, "verified");
    await store.apply(job.issueKey, "done");
    await record(context, {
      agent: "planner",
      action: "confirm fix",
      job: findJob(store, job.issueKey),
      change: `Confirmed: the fix to ${job.filePath} from run ${runId} is merged and gone from main`
    });
  }
}

async function listClosed(context: NightContext): Promise<void> {
  const { events } = await context.log.read();
  const listed = new Set(events.filter((e) => e.action === "report closed pr").map((e) => e.issueKey));
  for (const { issueKey, prUrl } of context.ledger.all()) {
    if (prUrl === null || listed.has(issueKey)) continue;
    const found = await context.services.prs.findForIssue(issueKey);
    if (!found.ok || found.pullRequest?.state !== "CLOSED") continue;
    await record(context, {
      agent: "planner",
      action: "report closed pr",
      result: "refused",
      issueKey,
      change: `PR #${String(pullRequestNumber(prUrl))} was closed without merging. A person should look: ${prUrl}`
    });
  }
}

async function reviewEarlierNights(context: NightContext): Promise<void> {
  const runs = await readdir(path.join(context.paths.dataDir, "runs"));
  for (const runId of runs.filter((name) => /^\d{4}-\d{2}-\d{2}(-\d+)?$/.test(name)).sort((a, b) => a.localeCompare(b))) {
    await confirmNight(context, runId);
  }
  await listClosed(context);
}

/** Finishes in-flight work first, then takes queued jobs one at a time. */
async function workQueue(context: NightContext, agents: Agents, deadline: number): Promise<void> {
  for (;;) {
    const unfinished = context.store.resumable()[0];
    if (unfinished === undefined && deadline > 0 && context.services.now().getTime() >= deadline) return;
    const job = unfinished ?? context.store.claimNext();
    if (job === null) return;
    const before = findJob(context.store, job.issueKey);
    await agents.work(job.issueKey);
    const after = findJob(context.store, job.issueKey);
    // Guards an unattended night against spinning on one job for hours.
    if (after.state === before.state && after.attempts === before.attempts) {
      throw new Error(`Job ${job.issueKey} did not move from ${after.state}`);
    }
  }
}

async function announce(context: NightContext, resumed: boolean): Promise<void> {
  const { config, store, budget } = context;
  const { mode, capUsd, spentUsd } = budget.state();
  const was = budget.switchedFrom === null ? "" : ` (was ${budget.switchedFrom})`;
  const wallet = `mode ${mode}${was}, $${spentUsd.toFixed(2)} of $${capUsd.toFixed(2)} spent`;
  const counts = store.counts();
  const inFlight = store.resumable()[0];
  // A run stopped before its first step has nothing to resume: its log still needs a start line.
  const again = resumed && (await context.log.read()).events.length > 0;
  const change = again
    ? `Resumed run ${context.runId}: ${String(counts.pr_opened)} PRs already ready, ` +
      `${inFlight === undefined ? "no job half done" : `continuing ${inFlight.filePath} from ${inFlight.state}`}; ${wallet}`
    : `Started run ${context.runId} on ${config.target.repository}, Sonar project ${config.sonar.projectKey}, ${wallet}`;
  await record(context, { agent: "planner", action: again ? "resume run" : "start run", change });
}

/**
 * A new mode may take what the old one set aside. A job whose PR was closed or is ready
 * is left alone, so nothing is paid for twice.
 */
async function requeueDeferred(context: NightContext): Promise<void> {
  for (const job of context.store.all().filter((candidate) => candidate.state === "deferred")) {
    if (await hasFinishedPr(context, job.issueKey)) continue;
    await context.store.apply(job.issueKey, "queued");
    await record(context, {
      agent: "planner",
      action: "requeue job",
      job: findJob(context.store, job.issueKey),
      change: `Queued ${job.filePath} again for the new mode`
    });
  }
}

async function shift(context: NightContext, options: NightOptions, deadline: number): Promise<void> {
  const agents = createAgents(context, await loadAgentFiles(options.projectDir));
  await settleLedger(context);
  // The clone may still be on a half-done issue branch, so finish that before planning.
  await workQueue(context, agents, deadline);
  for (;;) {
    await reviewEarlierNights(context);
    await agents.plan();
    await workQueue(context, agents, deadline);
    const wait = options.everyMinutes * 60_000;
    if (context.services.now().getTime() + wait >= deadline) return;
    await record(context, {
      agent: "planner",
      action: "wait",
      change: `Queue empty. Looking for new issues again in ${String(options.everyMinutes)} minutes`
    });
    await context.services.sleep(wait);
  }
}

export async function runNight(options: NightOptions): Promise<NightResult> {
  const stateDir = path.join(options.dataDir, "state");
  const release = await acquireLock(path.join(stateDir, "night.lock"));
  try {
    const pointerFile = path.join(stateDir, "current-run.json");
    const { pointer, resumed } = await choosePointer(options, pointerFile);
    const context = await openContext(options, pointer.runId);
    await announce(context, resumed);
    if (context.budget.switchedFrom !== null) await requeueDeferred(context);
    await shift(context, options, options.hours > 0 ? Date.parse(pointer.deadline) : 0);
    const counts = context.store.counts();
    const { spentUsd, capUsd } = context.budget.state();
    await record(context, {
      agent: "planner",
      action: "finish run",
      change:
        `Finished: ${String(counts.pr_opened + counts.done)} PRs, ${String(counts.quarantined)} quarantined, ` +
        `${String(counts.deferred)} deferred, $${spentUsd.toFixed(2)} of $${capUsd.toFixed(2)} spent`
    });
    await writeJsonAtomic(pointerFile, { ...pointer, finished: true });
    return { runId: pointer.runId, runDir: context.runDir, resumed };
  } finally {
    await release();
  }
}
