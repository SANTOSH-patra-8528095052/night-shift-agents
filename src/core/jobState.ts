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

export function transition(job: Job, to: JobState): TransitionResult {
  if (isTerminal(job.state)) {
    return { ok: false, reason: `illegal transition: ${job.state} -> ${to}` };
  }

  if (to === 'deferred') {
    return { ok: true, job: Object.freeze({ ...job, state: to }) };
  }

  if (to === 'quarantined') {
    if (job.attempts < 2) {
      return {
        ok: false,
        reason: `two attempts are required: ${job.state} -> quarantined`
      };
    }

    return { ok: true, job: Object.freeze({ ...job, state: to }) };
  }

  const from = job.state;

  const forwardNext: Partial<Record<JobState, JobState>> = {
    queued: 'claimed',
    claimed: 'patched',
    patched: 'tests_passed',
    tests_passed: 'gate_pending',
    gate_pending: 'gate_passed',
    gate_passed: 'verified',
    verified: 'pr_opened',
    pr_opened: 'done'
  };

  if (forwardNext[from] === to) {
    return { ok: true, job: Object.freeze({ ...job, state: to }) };
  }

  return { ok: false, reason: `illegal transition: ${from} -> ${to}` };
}

export function isTerminal(state: JobState): boolean {
  return state === 'done' || state === 'quarantined' || state === 'deferred';
}
