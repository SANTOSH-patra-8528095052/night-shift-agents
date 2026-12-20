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
  /** Number of failed attempts (strikes) so far. */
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

/** How many failures a job may have before it is quarantined. */
export type StrikeLimit = 1 | 2 | 3;

export const DEFAULT_STRIKE_LIMIT: StrikeLimit = 2;

export interface TransitionOptions {
  readonly strikeLimit?: StrikeLimit;
  /** Required when an in-flight job goes to queued or quarantined. */
  readonly failureReason?: string | null;
}

const forwardNext: Readonly<Partial<Record<JobState, JobState>>> = {
  queued: 'claimed',
  claimed: 'patched',
  patched: 'tests_passed',
  tests_passed: 'gate_pending',
  gate_pending: 'gate_passed',
  // The PR is opened as a draft earlier; pr_opened means marked ready for review.
  gate_passed: 'pr_opened',
  // Confirmed on a later run, once the PR is merged and main is rescanned.
  pr_opened: 'verified',
  verified: 'done'
};

/** A PR ready for review exists, or the job is final: no defer, requeue or quarantine. */
const cannotFail: ReadonlySet<JobState> = new Set<JobState>([
  'pr_opened',
  'verified',
  'done',
  'quarantined'
]);

const needsPrUrl: ReadonlySet<JobState> = new Set<JobState>(['pr_opened', 'verified', 'done']);

export function transition(
  job: Job,
  to: JobState,
  options: TransitionOptions = {}
): TransitionResult {
  if (job.state === 'deferred') {
    return to === 'queued' ? moveTo(job, to) : illegal(job, to);
  }
  if (cannotFail.has(job.state)) {
    return moveForward(job, to);
  }
  if (to === 'deferred') {
    return moveTo(job, to);
  }
  if (to === 'queued' || to === 'quarantined') {
    return isInFlight(job.state) ? failTo(job, to, options) : leaveQueue(job, to, options);
  }
  return moveForward(job, to);
}

/** True when the job gets no more work in this run. Only deferred can be queued again. */
export function isTerminal(state: JobState): boolean {
  return state === 'done' || state === 'quarantined' || state === 'deferred';
}

/**
 * True when work on the job has started and must be finished before new work. pr_opened
 * is not in flight: it rests there, possibly for days, until a human merges the PR.
 */
export function isInFlight(state: JobState): boolean {
  return state !== 'queued' && state !== 'pr_opened' && !isTerminal(state);
}

/** Where an in-flight job goes if its current attempt fails. */
export function stateAfterFailure(
  job: Job,
  strikeLimit: StrikeLimit = DEFAULT_STRIKE_LIMIT
): 'queued' | 'quarantined' {
  return job.attempts + 1 >= strikeLimit ? 'quarantined' : 'queued';
}

function moveForward(job: Job, to: JobState): TransitionResult {
  if (forwardNext[job.state] !== to) {
    return illegal(job, to);
  }
  if (needsPrUrl.has(to) && job.prUrl === null) {
    return { ok: false, reason: `prUrl is required: ${job.state} -> ${to}` };
  }
  return moveTo(job, to);
}

function failTo(
  job: Job,
  to: 'queued' | 'quarantined',
  options: TransitionOptions
): TransitionResult {
  const strikeLimit = options.strikeLimit ?? DEFAULT_STRIKE_LIMIT;
  const reason = options.failureReason?.trim() ?? '';
  if (reason === '') {
    return { ok: false, reason: `a failure reason is required: ${job.state} -> ${to}` };
  }
  if (stateAfterFailure(job, strikeLimit) !== to) {
    return strikeMismatch(job, to, strikeLimit);
  }
  return moveTo({ ...job, attempts: job.attempts + 1, lastFailureReason: reason }, to);
}

/** A queued job is quarantined when the strike limit drops to what it already has. */
function leaveQueue(
  job: Job,
  to: 'queued' | 'quarantined',
  options: TransitionOptions
): TransitionResult {
  if (to === 'queued') {
    return illegal(job, to);
  }
  const strikeLimit = options.strikeLimit ?? DEFAULT_STRIKE_LIMIT;
  return job.attempts >= strikeLimit ? moveTo(job, to) : strikeMismatch(job, to, strikeLimit);
}

function moveTo(job: Job, state: JobState): TransitionResult {
  return { ok: true, job: Object.freeze({ ...job, state }) };
}

function illegal(job: Job, to: JobState): TransitionResult {
  return { ok: false, reason: `illegal transition: ${job.state} -> ${to}` };
}

function strikeMismatch(job: Job, to: JobState, strikeLimit: StrikeLimit): TransitionResult {
  return {
    ok: false,
    reason:
      `strike limit ${String(strikeLimit)} with ${String(job.attempts)} earlier ` +
      `failed attempts does not allow: ${job.state} -> ${to}`
  };
}
