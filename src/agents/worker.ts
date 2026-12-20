import { existsSync } from "node:fs";
import path from "node:path";

import { estimateCostUsd, estimateFileTokens, modelFor } from "../core/budget.js";
import { stateAfterFailure, type Job, type JobState } from "../core/jobState.js";
import type { GateStatus, SonarIssue } from "../sonar/client.js";
import type { GitFailure } from "../worker/gitOps.js";
import type { PullRequestFailure } from "../worker/pullRequests.js";
import { findJob, pullRequestNumber, record, type NightContext } from "./context.js";
import { adapterCommand, fileText, loadIssues } from "./planner.js";

export type WorkerStep = "handoff" | "claim" | "patch" | "test" | "publish" | "gate" | "ready";

export interface StepOutcome {
  readonly step: WorkerStep;
  /** done: moved on. skipped: already done or the attempt is over. failed or deferred: this attempt ended. */
  readonly status: "done" | "skipped" | "failed" | "deferred";
}

type Action = (context: NightContext, job: Job) => Promise<StepOutcome>;

const done = (step: WorkerStep): StepOutcome => ({ step, status: "done" });

function describeProblem(failure: GitFailure | PullRequestFailure): string {
  return `${failure.reason}: ${failure.detail}`;
}

/**
 * A broken tool of ours (GitHub, git) is not the issue's fault, so it earns no strike.
 * The job is set aside, and the branch already pushed is picked up on a later night.
 */
async function infrastructureFailure(context: NightContext, job: Job, step: WorkerStep, reason: string): Promise<StepOutcome> {
  await context.store.apply(job.issueKey, "deferred");
  await record(context, {
    agent: "worker",
    action: "defer job",
    result: "deferred",
    job: findJob(context.store, job.issueKey),
    change: `Deferred ${job.filePath}: the ${step} step could not run, not the fix's fault: ${reason}`
  });
  return { step, status: "deferred" };
}

/** Ends this attempt: back to the queue, or quarantined at the mode's strike limit. */
async function fail(context: NightContext, job: Job, step: WorkerStep, reason: string): Promise<StepOutcome> {
  const { strikes } = context.config.modes[context.budget.state().mode];
  const to = stateAfterFailure(job, strikes);
  await context.store.apply(job.issueKey, to, { lastFailureReason: reason }, strikes);
  const after = findJob(context.store, job.issueKey);
  const strike = `attempt ${String(after.attempts)} of ${String(strikes)}`;
  await record(context, {
    agent: "worker",
    action: to === "quarantined" ? "quarantine job" : "fail attempt",
    result: "failed",
    job: after,
    gate: step === "gate" ? "failed" : "not_run",
    change: `${job.filePath} ${step} failed (${strike}): ${reason}`
  });
  return { step, status: "failed" };
}

async function defer(context: NightContext, job: Job, reason: string): Promise<StepOutcome> {
  await context.store.apply(job.issueKey, "deferred");
  await record(context, {
    agent: "worker",
    action: "defer job",
    result: "deferred",
    job,
    change: `Deferred ${job.filePath} to another night: ${reason}`
  });
  return { step: "claim", status: "deferred" };
}

/** The planner passes one queued job to the worker, saying what kind of change it is. */
async function handoff(context: NightContext, job: Job): Promise<StepOutcome> {
  const attempt = `attempt ${String(job.attempts + 1)}`;
  const { events } = await context.log.read();
  const already = events.some(
    (event) => event.action === "hand off" && event.issueKey === job.issueKey && event.change?.endsWith(attempt)
  );
  if (already) return { step: "handoff", status: "skipped" };
  const approval = job.bucket === "AUTO" ? "safe to fix unattended" : "a person must approve the fix";
  await record(context, {
    agent: "planner",
    action: "hand off",
    job,
    change: `Handed ${job.filePath} ${job.ruleId} to the worker: ${job.bucket}, ${approval}, ${attempt}`
  });
  return done("handoff");
}

/** Claims the job only when the mode allows it and the estimate fits in the wallet. */
const claim: Action = async (context, job) => {
  const mode = context.config.modes[context.budget.state().mode];
  if (job.bucket === "PROPOSE" && !mode.propose) {
    return defer(context, job, `${context.budget.state().mode} mode takes AUTO issues only`);
  }
  const fileTokens = estimateFileTokens(await fileText(context, job.filePath));
  if (fileTokens > mode.maxFileTokens) return defer(context, job, "the file is too large for this mode");
  const rate = context.config.rates[modelFor(mode, job.bucket)];
  if (rate === undefined) throw new Error("No rate for the configured model");
  const estimate = estimateCostUsd(rate, fileTokens);
  if (!(await context.budget.reserve(job.issueKey, estimate))) {
    const left = context.budget.remainingUsd().toFixed(2);
    return defer(context, job, `estimate $${estimate.toFixed(2)} is over the $${left} left in the budget`);
  }
  await context.store.apply(job.issueKey, "claimed");
  await record(context, {
    agent: "worker",
    action: "claim job",
    job,
    change: `Claimed ${job.filePath}: estimate $${estimate.toFixed(2)}, model ${modelFor(mode, job.bucket)}`
  });
  return done("claim");
};

function issueMessage(issue: SonarIssue, job: Job): string {
  if (job.lastFailureReason === null) return issue.message;
  return `${issue.message}\nAn earlier attempt failed: ${job.lastFailureReason}. Avoid repeating it.`;
}

async function chargeAndMaybeDownshift(context: NightContext, job: Job, costUsd: number | null): Promise<void> {
  await context.budget.settle(job.issueKey, costUsd);
  const next = await context.budget.downshiftIfNeeded();
  if (next === null) return;
  const { startMode, spentUsd, capUsd } = context.budget.state();
  await record(context, {
    agent: "worker",
    action: "downshift mode",
    change: `Downshifted from ${startMode} to ${next} after spending $${spentUsd.toFixed(2)} of $${capUsd.toFixed(2)}`
  });
}

/** Runs Tirion on a fresh issue branch, or on the pushed one when an earlier gate failed. */
const patch: Action = async (context, job) => {
  const { services, paths, config } = context;
  const issue = (await loadIssues(context.runDir))[job.issueKey];
  if (issue === undefined) return fail(context, job, "patch", "the issue details are missing");
  const branch = await services.git.startBranch(job.issueKey);
  if (!branch.ok) return fail(context, job, "patch", describeProblem(branch));
  const model = modelFor(config.modes[context.budget.state().mode], job.bucket);
  const fixed = await services.tirion.fixFile({
    repoDir: paths.repoDir,
    filePath: job.filePath,
    ruleId: job.ruleId,
    ruleDescription: await services.sonar.getRuleName(config.sonar.organization, job.ruleId),
    issueMessage: issueMessage(issue, job),
    line: issue.line,
    model,
    timeoutMs: config.tirion.timeoutMs
  });
  await chargeAndMaybeDownshift(context, job, fixed.costUsd);
  const spend = { tokens: fixed.tokens, costUsd: fixed.costUsd };
  await record(context, {
    agent: "worker",
    action: "run tirion",
    result: fixed.ok ? "ok" : "failed",
    job,
    ...spend,
    change: `${fixed.change} Model ${model}.`
  });
  if (!fixed.ok) return fail(context, job, "patch", `Tirion ${fixed.reason}`);
  const only = await services.git.checkOnlyTargetChanged(job.filePath);
  if (!only.ok) return fail(context, job, "patch", describeProblem(only));
  const diff = await services.git.describeDiff(job.filePath);
  if (!diff.ok) return fail(context, job, "patch", describeProblem(diff));
  const costUsd = job.costUsd + (fixed.costUsd ?? 0);
  await context.store.apply(job.issueKey, "patched", { costUsd });
  await record(context, { agent: "worker", action: "patch file", job, change: diff.summary });
  return done("patch");
};

/** Runs the tests on the change, then commits it so that it survives a restart. */
const test: Action = async (context, job) => {
  const { services, paths, adapter, config } = context;
  const installed = existsSync(path.join(paths.repoDir, "node_modules"));
  const tested = await services.runTests({
    repoDir: paths.repoDir,
    install: installed ? null : adapterCommand(adapter.install),
    test: adapterCommand(adapter.test),
    timeoutMs: config.testTimeoutMs
  });
  if (!tested.ok) {
    await services.git.discardAttempt(job.issueKey);
    return fail(context, job, "test", tested.change);
  }
  const committed = await services.git.commitTarget(job);
  if (!committed.ok) return fail(context, job, "test", describeProblem(committed));
  await context.store.apply(job.issueKey, "tests_passed", {
    commitSha: committed.commitSha,
    branch: `night-shift/${job.issueKey}`
  });
  const after = findJob(context.store, job.issueKey);
  await record(context, { agent: "worker", action: "test change", job: after, change: `Tests passed for ${job.filePath}` });
  return done("test");
};

async function ensureDraft(context: NightContext, job: Job): Promise<string | PullRequestFailure> {
  const { ledger, services, crashPoint } = context;
  const reserved = ledger.get(job.issueKey) ?? (await ledger.reserve(job.issueKey));
  if (reserved.prUrl !== null) return reserved.prUrl;
  const issue = (await loadIssues(context.runDir))[job.issueKey];
  await crashPoint("publish:pr-reserved");
  const draft = await services.prs.createDraft({
    issueKey: job.issueKey,
    ruleId: job.ruleId,
    filePath: job.filePath,
    line: issue?.line ?? null,
    issueMessage: issue?.message ?? job.ruleId
  });
  if (!draft.ok) return draft;
  await crashPoint("publish:pr-created");
  await ledger.recordUrl(job.issueKey, draft.pullRequest.url);
  return draft.pullRequest.url;
}

/** Pushes the commit and makes sure the one draft PR for this issue exists. */
const publish: Action = async (context, job) => {
  const pushed = await context.services.git.pushBranch(job.issueKey, job.filePath);
  if (!pushed.ok) return infrastructureFailure(context, job, "publish", describeProblem(pushed));
  const url = await ensureDraft(context, job);
  if (typeof url !== "string") return infrastructureFailure(context, job, "publish", describeProblem(url));
  if (job.prUrl === null) await context.store.recordPrOpened(job.issueKey, url);
  if (job.bucket === "PROPOSE") {
    const labelled = await context.services.prs.addNeedsHumanLabel(pullRequestNumber(url));
    if (!labelled.ok) return infrastructureFailure(context, job, "publish", describeProblem(labelled));
  }
  await context.store.apply(job.issueKey, "gate_pending", { commitSha: pushed.commitSha });
  const after = findJob(context.store, job.issueKey);
  const label = job.bucket === "PROPOSE" ? ", labelled needs-human" : "";
  await record(context, {
    agent: "worker",
    action: "push commit",
    job: after,
    change: `Pushed ${pushed.commitSha.slice(0, 7)} to the draft PR${label}`
  });
  return done("publish");
};

/** Waits, a limited number of times, for the gate result of exactly the pushed commit. */
async function pollGate(context: NightContext, number: number, commitSha: string | null): Promise<GateStatus> {
  const { config, services } = context;
  for (let poll = 0; poll < config.gate.maxPolls; poll += 1) {
    const analysis = await services.sonar.getPullRequestAnalysis(config.sonar.projectKey, number);
    // A result for an older commit of the same PR says nothing about this one.
    if (analysis !== null && analysis.commitSha === commitSha && analysis.gate !== "pending") return analysis.gate;
    await services.sleep(config.gate.intervalMs);
  }
  return "pending";
}

const gate: Action = async (context, job) => {
  if (job.prUrl === null) return fail(context, job, "gate", "there is no pull request");
  const verdict = await pollGate(context, pullRequestNumber(job.prUrl), job.commitSha);
  const commit = String(job.commitSha).slice(0, 7);
  if (verdict === "failed") return fail(context, job, "gate", `quality gate failed on commit ${commit}`);
  if (verdict === "pending") {
    return fail(context, job, "gate", "no gate result for the pushed commit within the polling limit");
  }
  await context.store.apply(job.issueKey, "gate_passed");
  const change = `Quality gate passed on commit ${commit}`;
  await record(context, { agent: "worker", action: "check gate", job, gate: "passed", change });
  return done("gate");
};

const ready: Action = async (context, job) => {
  if (job.prUrl === null) return fail(context, job, "ready", "there is no pull request");
  const marked = await context.services.prs.markReady(pullRequestNumber(job.prUrl));
  if (!marked.ok) return infrastructureFailure(context, job, "ready", describeProblem(marked));
  await context.store.apply(job.issueKey, "pr_opened");
  const next = job.bucket === "PROPOSE" ? "a person must approve it" : "a person must merge it";
  await record(context, {
    agent: "worker",
    action: "mark ready",
    job,
    gate: "passed",
    change: `PR for ${job.filePath} is ready: ${next}. Fix awaiting confirmation on main`
  });
  return done("ready");
};

/** The state a job must be in for a step to have work to do. */
const actions: Readonly<Record<WorkerStep, { readonly from: JobState; readonly run: Action }>> = {
  handoff: { from: "queued", run: handoff },
  claim: { from: "queued", run: claim },
  patch: { from: "claimed", run: patch },
  test: { from: "patched", run: test },
  publish: { from: "tests_passed", run: publish },
  gate: { from: "gate_pending", run: gate },
  ready: { from: "gate_passed", run: ready }
};

/** Runs one step. A step that was already done, before a restart, does nothing. */
export async function runStep(context: NightContext, issueKey: string, step: WorkerStep): Promise<StepOutcome> {
  const job = findJob(context.store, issueKey);
  const { from, run } = actions[step];
  if (job.state !== from) return { step, status: "skipped" };
  const outcome = await run(context, job);
  await context.crashPoint(step);
  return outcome;
}
