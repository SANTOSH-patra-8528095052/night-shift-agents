import path from "node:path";

import type { Adapter } from "../core/adapter.js";
import type { Budget } from "../core/budget.js";
import type { EventLog } from "../core/eventLog.js";
import type { AgentEvent, AgentName, GateVerdict, StepResult } from "../core/events.js";
import type { Job } from "../core/jobState.js";
import type { JobStore } from "../core/jobStore.js";
import type { PrLedger } from "../core/prLedger.js";
import type { SonarClient, SonarIssue } from "../sonar/client.js";
import type { GitOps } from "../worker/gitOps.js";
import type { PullRequests } from "../worker/pullRequests.js";
import type { TestRequest, TestRunResult } from "../worker/testRunner.js";
import type { TirionRunner } from "../worker/tirionRunner.js";
import { oneLine } from "../worker/values.js";
import type { NightConfig } from "./config.js";

/** Everything that reaches outside the process, so a test can stand in for it. */
export interface NightServices {
  readonly sonar: SonarClient;
  readonly git: GitOps;
  readonly prs: PullRequests;
  readonly tirion: TirionRunner;
  readonly runTests: (request: TestRequest) => Promise<TestRunResult>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
}

export interface NightPaths {
  /** Holds runs/, state/ and work/. */
  readonly dataDir: string;
  readonly adaptersDir: string;
  /** The worker's own clone of the target repository. */
  readonly repoDir: string;
}

export interface NightContext {
  readonly config: NightConfig;
  readonly services: NightServices;
  readonly paths: NightPaths;
  readonly runId: string;
  readonly runDir: string;
  readonly adapter: Adapter;
  readonly store: JobStore;
  readonly ledger: PrLedger;
  readonly log: EventLog;
  readonly budget: Budget;
  /** Called at named points so the pull-the-plug test can kill the process there. */
  readonly crashPoint: (name: string) => Promise<void>;
}

export interface EventDetails {
  readonly agent: AgentName;
  readonly action: string;
  readonly change: string;
  readonly result?: StepResult;
  readonly job?: Job | undefined;
  readonly issueKey?: string;
  readonly ruleId?: string;
  readonly gate?: GateVerdict;
  readonly tokens?: number | null;
  readonly costUsd?: number | null;
}

export function runDirFor(dataDir: string, runId: string): string {
  return path.join(dataDir, "runs", runId);
}

type JobFields = Pick<AgentEvent, "issueKey" | "ruleId" | "commitSha" | "prUrl">;

function jobFields(details: EventDetails): JobFields {
  const job: Partial<Job> = details.job ?? {};
  const { issueKey = job.issueKey, ruleId = job.ruleId } = details;
  const { commitSha = null, prUrl = null } = job;
  return { issueKey: issueKey ?? null, ruleId: ruleId ?? null, commitSha, prUrl };
}

export async function record(context: Pick<NightContext, "log" | "services">, details: EventDetails): Promise<void> {
  const { result = "ok", gate = "not_run", tokens = null, costUsd = null } = details;
  const event: AgentEvent = {
    ...jobFields(details),
    stepId: await context.log.nextStepId(),
    ts: context.services.now().toISOString(),
    agent: details.agent,
    action: details.action,
    result,
    gateVerdict: gate,
    tokens,
    costUsd,
    change: oneLine(details.change)
  };
  await context.log.append(event);
}

export function findJob(store: JobStore, issueKey: string): Job {
  const job = store.all().find((candidate) => candidate.issueKey === issueKey);
  if (job === undefined) throw new Error(`No job for issue ${issueKey}`);
  return job;
}

export function pullRequestNumber(prUrl: string): number {
  const number = Number(prUrl.split("/").at(-1));
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Not a pull request URL: ${prUrl}`);
  return number;
}

/** The issue as last fetched, saved beside the queue so a restart need not refetch it. */
export type IssueIndex = Readonly<Record<string, SonarIssue>>;
