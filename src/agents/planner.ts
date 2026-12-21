import { readFile } from "node:fs/promises";
import path from "node:path";

import { loadCoverage, type CoverageReport } from "../core/coverage.js";
import type { Job } from "../core/jobState.js";
import { readJsonIfPresent, writeJsonAtomic } from "../core/jobStore.js";
import { triage, type TriageDecision } from "../core/triage.js";
import type { SonarIssue } from "../sonar/client.js";
import { parseCommand, type CommandSpec } from "../worker/testRunner.js";
import { isIssueKey } from "../worker/values.js";
import { record, type IssueIndex, type NightContext } from "./context.js";

export interface Plan {
  readonly found: number;
  readonly queued: number;
  readonly refused: number;
  readonly skipped: number;
}

const issuesFile = (runDir: string): string => path.join(runDir, "issues.json");

export function adapterCommand(command: string): CommandSpec {
  const spec = parseCommand(command);
  if (spec === null) throw new Error(`The adapter command cannot run without a shell: ${command}`);
  return spec;
}

/** Updates the clone and runs its tests, so that triage sees coverage of today's code. */
export async function freshCoverage(
  context: Pick<NightContext, "services" | "paths" | "adapter" | "config">
): Promise<CoverageReport> {
  const { services, paths, adapter, config } = context;
  const synced = await services.git.syncMain();
  if (!synced.ok) throw new Error(`Cannot update the target clone: ${synced.detail}`);
  const tested = await services.runTests({
    repoDir: paths.repoDir,
    install: adapterCommand(adapter.install),
    test: adapterCommand(adapter.test),
    timeoutMs: config.testTimeoutMs
  });
  if (!tested.ok) {
    throw new Error(`The target's own tests fail on main, so nothing is safe to change. ${tested.change}`);
  }
  return loadCoverage(paths.repoDir, adapter.coverage);
}

function newJob(issue: SonarIssue, decision: TriageDecision): Job {
  return {
    issueKey: issue.key,
    ruleId: issue.rule,
    bucket: decision.bucket,
    filePath: issue.component,
    state: "queued",
    attempts: 0,
    lastFailureReason: null,
    branch: null,
    commitSha: null,
    prUrl: null,
    costUsd: 0
  };
}

export async function loadIssues(runDir: string): Promise<IssueIndex> {
  // Written only by planNight, from issues the Sonar client validated.
  return ((await readJsonIfPresent(issuesFile(runDir))) ?? {}) as IssueIndex;
}

/** AUTO before PROPOSE, then by file, so the safest work is done first. */
export function byRisk(a: Pick<Job, "bucket" | "filePath">, b: Pick<Job, "bucket" | "filePath">): number {
  return a.bucket.localeCompare(b.bucket) || a.filePath.localeCompare(b.filePath);
}

interface Sorted {
  readonly jobs: Job[];
  refused: number;
  skipped: number;
}

/**
 * An issue with a PR is left alone, unless that PR is still a draft: then an earlier
 * night stopped half way (a broken tool, say) and the same PR is finished.
 */
export async function hasFinishedPr(context: NightContext, issueKey: string): Promise<boolean> {
  if (context.ledger.get(issueKey) === null) return false;
  const found = await context.services.prs.findForIssue(issueKey);
  return !(found.ok && found.pullRequest?.state === "OPEN" && found.pullRequest.isDraft);
}

async function sortIssue(
  context: NightContext,
  issue: SonarIssue,
  coverage: CoverageReport,
  sorted: Sorted
): Promise<void> {
  const about = { agent: "planner" as const, issueKey: issue.key, ruleId: issue.rule };
  const where = `${issue.component}:${String(issue.line ?? 0)}`;
  if (!isIssueKey(issue.key) || (await hasFinishedPr(context, issue.key))) {
    sorted.skipped += 1;
    const change = `Skipped ${where}: a pull request already exists for this issue`;
    await record(context, { ...about, action: "skip issue", change });
    return;
  }
  const decision = triage({
    issue,
    hasCoverage: coverage.hasCoverage(issue.component),
    sensitivePaths: context.adapter.sensitivePaths,
    ruleOverrides: context.adapter.ruleOverrides
  });
  const refused = decision.bucket === "REFUSE";
  if (refused) sorted.refused += 1;
  else sorted.jobs.push(newJob(issue, decision));
  await record(context, {
    ...about,
    action: "triage issue",
    result: refused ? "refused" : "ok",
    change: `${decision.bucket} ${where} ${issue.rule} | ${decision.reason}`
  });
}

/** Fetch, triage with fresh coverage, and add what is safe to the queue. */
export async function planNight(context: NightContext): Promise<Plan> {
  const { config, services, runDir } = context;
  const open = await services.sonar.fetchOpenIssues(config.sonar.projectKey);
  const known = await loadIssues(runDir);
  const fresh = open.filter((issue) => !Object.hasOwn(known, issue.key));
  const sorted: Sorted = { jobs: [], refused: 0, skipped: 0 };
  if (fresh.length > 0) {
    const coverage = await freshCoverage(context);
    for (const issue of fresh) await sortIssue(context, issue, coverage, sorted);
  }
  await context.store.add(sorted.jobs.toSorted(byRisk));
  // Saved last: a crash before this line repeats the triage rather than losing an issue.
  const index = Object.fromEntries(fresh.map((issue) => [issue.key, issue]));
  await writeJsonAtomic(issuesFile(runDir), { ...known, ...index });
  const plan = { found: open.length, queued: sorted.jobs.length, refused: sorted.refused, skipped: sorted.skipped };
  await record(context, {
    agent: "planner",
    action: "plan night",
    change:
      `Found ${String(plan.found)} open issues: ${String(plan.queued)} queued, ${String(plan.refused)} refused, ` +
      `${String(plan.skipped)} already have a PR`
  });
  return plan;
}

export async function fileText(context: NightContext, filePath: string): Promise<string> {
  return readFile(path.join(context.paths.repoDir, filePath), "utf8");
}
