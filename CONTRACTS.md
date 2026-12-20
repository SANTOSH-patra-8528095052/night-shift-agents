## src/core/events.ts
export type AgentName = 'planner' | 'worker' | 'narrator';
export type StepResult = 'ok' | 'refused' | 'failed' | 'deferred';
export type GateVerdict = 'passed' | 'failed' | 'not_run';

export interface AgentEvent {
  readonly stepId: string;
  readonly ts: string;
  readonly agent: AgentName;
  readonly action: string;
  readonly result: StepResult;
  readonly issueKey: string | null;
  readonly ruleId: string | null;
  readonly gateVerdict: GateVerdict;
  readonly commitSha: string | null;
  readonly prUrl: string | null;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly change: string | null;
}

export function formatStepId(n: number): string;
export function validateEvent(value: unknown): AgentEvent;

## src/core/eventLog.ts
export interface EventLog {
  append(event: AgentEvent): Promise<void>;
  read(): Promise<{ events: AgentEvent[]; skippedLines: number }>;
}

export function openEventLog(dir: string): EventLog;

## src/core/jobState.ts
export type JobState =
  | 'queued' | 'claimed' | 'patched' | 'tests_passed' | 'gate_pending'
  | 'gate_passed' | 'verified' | 'pr_opened' | 'done'
  | 'quarantined' | 'deferred';

export type Bucket = 'AUTO' | 'PROPOSE' | 'REFUSE';

export interface Job {
  readonly issueKey: string;
  readonly ruleId: string;
  readonly bucket: Bucket;
  readonly filePath: string;
  readonly state: JobState;
  readonly attempts: number;
  readonly lastFailureReason: string | null;
  readonly branch: string | null;
  readonly commitSha: string | null;
  readonly prUrl: string | null;
  readonly costUsd: number;
}

export type TransitionResult =
  | { readonly ok: true; readonly job: Job }
  | { readonly ok: false; readonly reason: string };

export function transition(job: Job, to: JobState): TransitionResult;
export function isTerminal(state: JobState): boolean;

## src/core/jobStore.ts
export interface JobStore {
  all(): readonly Job[];
  claimNext(): Job | null;
  apply(issueKey: string, to: JobState, patch?: Partial<Job>): Promise<void>;
  recordPrOpened(issueKey: string, prUrl: string): Promise<void>;
  counts(): Readonly<Record<JobState, number>>;
}

export function loadOrCreate(dir: string, seed: readonly Job[]): Promise<JobStore>;

## src/sonar/client.ts
export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly type: 'BUG' | 'VULNERABILITY' | 'CODE_SMELL';
  readonly severity: string;
  readonly tags: readonly string[];
  readonly component: string;
  readonly line: number | null;
  readonly message: string;
}

export type GateStatus = 'passed' | 'failed' | 'pending';

export interface SonarClient {
  fetchOpenIssues(projectKey: string, branch?: string): Promise<SonarIssue[]>;
  getGateStatus(projectKey: string, branch: string): Promise<GateStatus>;
  isIssueResolved(issueKey: string): Promise<boolean>;
}

export function createSonarClient(baseUrl: string, token: string): SonarClient;

## src/core/triage.ts
export interface TriageInput {
  readonly issue: SonarIssue;
  readonly hasCoverage: boolean;
  readonly sensitivePaths: readonly string[];
  readonly ruleOverrides: Readonly<Record<string, Bucket>>;
}
export interface TriageDecision {
  readonly bucket: Bucket;
  readonly reason: string;
  readonly clause: number;
}
export function triage(input: TriageInput): TriageDecision;

## src/core/adapter.ts
export interface Adapter {
  readonly language: string;
  readonly detect: readonly string[];
  readonly install: string;
  readonly test: string;
  readonly coverage: { readonly format: string; readonly path: string };
  readonly sensitivePaths: readonly string[];
  readonly ruleOverrides: Readonly<Record<string, Bucket>>;
}

export function loadAdapter(adaptersDir: string, targetRepo: string): Promise<Adapter>;
