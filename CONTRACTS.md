# Contracts

The exported shapes other modules rely on. Every interface field is `readonly` in the code; that is left out here for length.

## Job lifecycle

```text
queued -> claimed -> patched -> tests_passed -> gate_pending -> gate_passed -> pr_opened -> verified -> done
```

- A draft PR is opened after `tests_passed`, because the gate is read from the PR. `pr_opened` means marked ready for review.
- `pr_opened` rests until a human merges. A later run moves it to `verified` once SonarQube marks the issue fixed on `main`.
- An in-flight job up to `gate_passed` can fail to `queued` or, at the strike limit, `quarantined`. It can also become `deferred`, which adds no strike.
- `deferred` can return to `queued`. `done` and `quarantined` are final.

## src/core/jobState.ts

```ts
type JobState = 'queued' | 'claimed' | 'patched' | 'tests_passed' | 'gate_pending' | 'gate_passed'
  | 'verified' | 'pr_opened' | 'done' | 'quarantined' | 'deferred';
type Bucket = 'AUTO' | 'PROPOSE' | 'REFUSE';
type StrikeLimit = 1 | 2 | 3; // default 2
interface Job {
  issueKey: string; ruleId: string; bucket: Bucket; filePath: string; state: JobState;
  attempts: number; lastFailureReason: string | null; branch: string | null;
  commitSha: string | null; prUrl: string | null; costUsd: number;
}
interface TransitionOptions { strikeLimit?: StrikeLimit; failureReason?: string | null }
type TransitionResult = { ok: true; job: Job } | { ok: false; reason: string };
function transition(job: Job, to: JobState, options?: TransitionOptions): TransitionResult;
function isTerminal(state: JobState): boolean;
function isInFlight(state: JobState): boolean;
function stateAfterFailure(job: Job, strikeLimit?: StrikeLimit): 'queued' | 'quarantined';
```

## src/core/jobStore.ts

```ts
type JobPatch = Partial<Omit<Job, 'issueKey' | 'state' | 'attempts'>>;
interface JobStore {
  all(): readonly Job[];
  resumable(): readonly Job[];             // finish these before claimNext()
  awaitingConfirmation(): readonly Job[];  // jobs in pr_opened
  claimNext(): Job | null;                 // throws while a job is in flight
  apply(issueKey: string, to: JobState, patch?: JobPatch, strikeLimit?: StrikeLimit): Promise<void>;
  recordPrOpened(issueKey: string, prUrl: string): Promise<void>;
  counts(): Record<JobState, number>;
}
function loadOrCreate(dir: string, seed: readonly Job[]): Promise<JobStore>; // merges new keys
```

## src/core/prLedger.ts

One PR per issue key, ever. The file lives outside the dated run folders. One process may use it at a time.

```ts
interface PrRecord { issueKey: string; branch: string; prUrl: string | null }
interface PrLedger {
  get(issueKey: string): PrRecord | null;
  reserve(issueKey: string): Promise<PrRecord>;
  recordUrl(issueKey: string, prUrl: string): Promise<void>;
  unresolved(): readonly PrRecord[]; // look each one up by branch after a restart
}
function prBranch(issueKey: string): string; // night-shift/<issueKey>
function openPrLedger(filePath: string): Promise<PrLedger>;
```

## src/core/events.ts and src/core/eventLog.ts

```ts
interface AgentEvent {
  stepId: string; ts: string; agent: 'planner' | 'worker' | 'narrator'; action: string;
  result: 'ok' | 'refused' | 'failed' | 'deferred';
  issueKey: string | null; ruleId: string | null; gateVerdict: 'passed' | 'failed' | 'not_run';
  commitSha: string | null; prUrl: string | null; tokens: number | null; costUsd: number | null;
  change: string | null; // one line, at most 200 characters
}
const CODE_CHANGING_ACTIONS: readonly string[]; // a successful step with one of these verbs needs `change`
function formatStepId(n: number): string;
function parseStepId(stepId: string): number | null;
function validateEvent(value: unknown): AgentEvent;
interface EventLog {
  append(event: AgentEvent): Promise<void>;
  read(): Promise<{ events: AgentEvent[]; skippedLines: number }>;
  nextStepId(): Promise<string>; // continues after a restart
}
function openEventLog(dir: string): EventLog;
```

## src/core/triage.ts, adapter.ts and coverage.ts

Triage order: security, sensitive path, no coverage, rule override, unused tag, then `PROPOSE`.

```ts
interface TriageInput {
  issue: SonarIssue; hasCoverage: boolean; sensitivePaths: readonly string[];
  ruleOverrides: Record<string, Bucket>;
}
interface TriageDecision { bucket: Bucket; reason: string; clause: number }
function triage(input: TriageInput): TriageDecision;
interface Adapter {
  language: string; detect: readonly string[]; install: string; test: string;
  coverage: { format: string; path: string }; sensitivePaths: readonly string[];
  ruleOverrides: Record<string, Bucket>;
}
function loadAdapter(adaptersDir: string, targetRepo: string): Promise<Adapter>;
interface CoverageReport { hasCoverage(repoRelativePath: string): boolean }
function parseLcov(text: string, repoRoot: string): CoverageReport;
function loadCoverage(repoRoot: string, coverage: Adapter['coverage']): Promise<CoverageReport>;
```

## src/sonar/client.ts

```ts
interface SonarIssue {
  key: string; rule: string;
  type: 'BUG' | 'VULNERABILITY' | 'CODE_SMELL' | 'SECURITY_HOTSPOT' | 'UNKNOWN';
  severity: string; tags: readonly string[];
  impacts: readonly { softwareQuality: string; severity: string }[];
  component: string; line: number | null; message: string;
}
type GateTarget = { branch: string } | { pullRequest: number };
interface SonarClient {
  fetchOpenIssues(projectKey: string, branch?: string): Promise<SonarIssue[]>;
  getGateStatus(projectKey: string, target: GateTarget): Promise<'passed' | 'failed' | 'pending'>;
  verifyIssue(issueKey: string): Promise<'resolved' | 'open' | 'unknown'>; // reads main, so only after merge
}
function createSonarClient(baseUrl: string, token: string): SonarClient;
```

`pending` also covers a PR that SonarQube does not know, so callers must limit polling.

## src/worker

Operations return `{ ok: true, change, ... }` or `{ ok: false, reason, change, ... }` and are safe to repeat. Full types are in each file.

| File | Entry point | Operations |
|---|---|---|
| `process.ts` | `runCommand(request)` | Runs one program without a shell, with a timeout |
| `tirionRunner.ts` | `createTirionRunner(config)` | `fixFile` |
| `testRunner.ts` | `runTests(request)` | Install, then test; `parseCommand` splits adapter commands |
| `gitOps.ts` | `createGitOps(config)` | `startBranch`, `listChangedFiles`, `checkOnlyTargetChanged`, `commitTarget`, `pushBranch`, `discardAttempt` |
| `pullRequests.ts` | `createPullRequests(config)` | `findForIssue`, `createDraft`, `markReady`, `addNeedsHumanLabel`; no merge |
