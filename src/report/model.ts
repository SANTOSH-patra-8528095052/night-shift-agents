import type { AgentEvent } from "../core/events.js";

/** Everything the report says comes from events.jsonl, and every entry keeps its step id. */
export type Outcome = "ready" | "confirmed" | "refused" | "quarantined" | "deferred" | "skipped" | "unfinished";

export interface IssueEntry {
  readonly issueKey: string;
  readonly ruleId: string;
  /** The file the log names for this issue, or null when no step names one. */
  readonly file: string | null;
  readonly outcome: Outcome;
  /** The step that decided the outcome. */
  readonly stepId: string;
  readonly ts: string;
  readonly summary: string;
  /** What the edit did, or null when nothing was edited. */
  readonly edit: string | null;
  readonly needsHuman: boolean;
  readonly prUrl: string | null;
  readonly commitSha: string | null;
  readonly costUsd: number | null;
  readonly steps: readonly AgentEvent[];
}

export interface NightReport {
  readonly runId: string;
  readonly projectKey: string | null;
  readonly entries: readonly IssueEntry[];
  readonly notices: readonly AgentEvent[];
  /** Sum of reported Tirion costs. */
  readonly reportedCostUsd: number;
  /** Tirion runs that did not report a cost, so the sum is incomplete. */
  readonly unpricedRuns: number;
  readonly tokens: number;
  readonly wallet: string | null;
  /** True when the log has a start but no finish: the run was stopped, or is still going. */
  readonly stopped: boolean;
  readonly downshift: AgentEvent | null;
  readonly resumes: readonly AgentEvent[];
  readonly skippedLines: number;
}

const decidingActions: ReadonlyArray<readonly [action: string, outcome: Outcome]> = [
  ["confirm fix", "confirmed"],
  ["mark ready", "ready"],
  ["quarantine job", "quarantined"],
  ["defer job", "deferred"],
  ["skip issue", "skipped"]
];

function decide(all: readonly AgentEvent[]): { outcome: Outcome; event: AgentEvent } {
  // A job queued again starts over: an earlier "deferred" no longer describes it.
  const requeued = all.findLastIndex((step) => step.action === "requeue job");
  const steps = requeued < 0 ? all : all.filter((step, i) => i >= requeued || step.action !== "defer job");
  for (const [action, outcome] of decidingActions) {
    const event = steps.findLast((step) => step.action === action);
    if (event !== undefined) return { outcome, event };
  }
  const triaged = steps.findLast((step) => step.action === "triage issue" && step.result === "refused");
  if (triaged !== undefined) return { outcome: "refused", event: triaged };
  return { outcome: "unfinished", event: steps.at(-1) as AgentEvent };
}

function sum(values: ReadonlyArray<number | null>): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function latest(steps: readonly AgentEvent[], field: "prUrl" | "commitSha"): string | null {
  return steps.findLast((step) => step[field] !== null)?.[field] ?? null;
}

function runCost(steps: readonly AgentEvent[]): number | null {
  const costs = steps.filter((step) => step.action === "run tirion").map((step) => step.costUsd);
  return costs.some((cost) => cost !== null) ? sum(costs) : null;
}

/** A path with an extension, as planner and worker messages write it, with an optional line after it. */
const filePattern = /(?<=^|\s)[\w./-]*[\w-]\.[A-Za-z]{1,5}(?=:\d|:?\s|:?$)/;

function namedFile(steps: readonly AgentEvent[]): string | null {
  for (const step of steps) {
    const found = filePattern.exec(step.change ?? "");
    if (found !== null) return found[0];
  }
  return null;
}

function toEntry(issueKey: string, steps: readonly AgentEvent[]): IssueEntry {
  const { outcome, event } = decide(steps);
  const triaged = steps.find((step) => step.action === "triage issue")?.change ?? "";
  return {
    issueKey,
    ruleId: steps.find((step) => step.ruleId !== null)?.ruleId ?? "unknown rule",
    file: namedFile(steps),
    outcome,
    stepId: event.stepId,
    ts: event.ts,
    summary: event.change ?? event.action,
    edit: steps.findLast((step) => step.action === "patch file")?.change ?? null,
    needsHuman: triaged.startsWith("PROPOSE "),
    prUrl: latest(steps, "prUrl"),
    commitSha: latest(steps, "commitSha"),
    costUsd: runCost(steps),
    steps
  };
}

function groupByIssue(events: readonly AgentEvent[]): ReadonlyMap<string, AgentEvent[]> {
  const byIssue = new Map<string, AgentEvent[]>();
  for (const event of events) {
    if (event.issueKey === null) continue;
    byIssue.set(event.issueKey, [...(byIssue.get(event.issueKey) ?? []), event]);
  }
  return byIssue;
}

/** The run's last word on itself: its finish line, or that it never wrote one. */
function standing(events: readonly AgentEvent[]): { wallet: string | null; stopped: boolean } {
  const last = events.findLast((event) => ["finish run", "resume run", "start run"].includes(event.action));
  if (last === undefined || last.action === "finish run") return { wallet: last?.change ?? null, stopped: false };
  const wallet = `This run has not finished. The last step is ${events.at(-1)?.stepId ?? "S-01"}. Start the night again to continue it.`;
  return { wallet, stopped: true };
}

export function buildReport(runId: string, events: readonly AgentEvent[], skippedLines: number): NightReport {
  const runs = events.filter((event) => event.action === "run tirion");
  const started = events.find((event) => event.action === "start run")?.change ?? "";
  return {
    runId,
    projectKey: /Sonar project ([\w.:-]+)/.exec(started)?.[1] ?? null,
    entries: [...groupByIssue(events)].map(([issueKey, steps]) => toEntry(issueKey, steps)),
    notices: events.filter((event) => event.issueKey === null),
    reportedCostUsd: sum(runs.map((event) => event.costUsd)),
    unpricedRuns: runs.filter((event) => event.costUsd === null).length,
    tokens: sum(runs.map((event) => event.tokens)),
    ...standing(events),
    downshift: events.find((event) => event.action === "downshift mode") ?? null,
    resumes: events.filter((event) => event.action === "resume run"),
    skippedLines
  };
}

export function withOutcome(report: NightReport, ...outcomes: readonly Outcome[]): readonly IssueEntry[] {
  return report.entries.filter((entry) => outcomes.includes(entry.outcome));
}
