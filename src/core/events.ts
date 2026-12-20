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

/**
 * First words of actions that edit code. An action reads "<verb> <object>", such as
 * "patch file". A successful step with one of these verbs must describe its change.
 */
export const CODE_CHANGING_ACTIONS: readonly string[] = [
  'patch',
  'edit',
  'fix',
  'refactor',
  'rewrite'
];

export function formatStepId(n: number): string {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new RangeError("stepId must be a whole number >= 1");
  }
  return 'S-' + String(n).padStart(2, '0');
}

/** The number in a step id, or null when the id is not one formatStepId would write. */
export function parseStepId(stepId: string): number | null {
  const n = Number(stepId.slice(2));
  const wellFormed = Number.isSafeInteger(n) && n >= 1 && formatStepId(n) === stepId;
  return wellFormed ? n : null;
}

export function validateEvent(value: unknown): AgentEvent {
  assertAgentEvent(value);
  return value;
}

function assertAgentEvent(value: unknown): asserts value is AgentEvent {
  expectStepId('stepId', value);
  expectTimestamp('ts', value);
  expectAgent('agent', value);
  const action = expectString('action', value);
  const result = expectStepResult('result', value);
  expectNullableString('issueKey', value);
  expectNullableString('ruleId', value);
  expectGateVerdict('gateVerdict', value);
  expectNullableString('commitSha', value);
  expectNullableString('prUrl', value);
  expectNullableNumber('tokens', value);
  expectNullableNumber('costUsd', value);
  const change = expectNullableString('change', value);

  if (result === 'ok' && change === null && changesCode(action)) {
    throw new Error('A code-modifying step needs a change description');
  }

  if (change !== null) {
    validateChangeString(change);
  }
}

function changesCode(action: string): boolean {
  const verb = action.trim().toLowerCase().split(/\s/, 1)[0] ?? '';
  return CODE_CHANGING_ACTIONS.includes(verb);
}

function expectStepId(field: string, value: unknown): void {
  if (parseStepId(expectString(field, value)) === null) {
    throw new Error(`Invalid format for field: ${field}`);
  }
}

/** Timestamps are UTC, exactly as Date.prototype.toISOString writes them. */
function expectTimestamp(field: string, value: unknown): void {
  const raw = expectString(field, value);
  const time = Date.parse(raw);
  if (Number.isNaN(time) || new Date(time).toISOString() !== raw) {
    throw new Error(`Invalid format for field: ${field}`);
  }
}

function expectString(field: string, value: unknown): string {
  const raw = readField(value, field);
  if (typeof raw !== 'string') {
    throw new Error(`Invalid type for field: ${field}`);
  }
  return raw;
}

function expectAgent(field: string, value: unknown): AgentName {
  const raw = readField(value, field);
  if (raw === 'planner' || raw === 'worker' || raw === 'narrator') {
    return raw;
  }
  throw new Error(`Invalid type for field: ${field}`);
}

function expectStepResult(field: string, value: unknown): StepResult {
  const raw = readField(value, field);
  if (raw === 'ok' || raw === 'refused' || raw === 'failed' || raw === 'deferred') {
    return raw;
  }
  throw new Error(`Invalid type for field: ${field}`);
}

function expectGateVerdict(field: string, value: unknown): GateVerdict {
  const raw = readField(value, field);
  if (raw === 'passed' || raw === 'failed' || raw === 'not_run') {
    return raw;
  }
  throw new Error(`Invalid type for field: ${field}`);
}

function expectNullableString(field: string, value: unknown): string | null {
  const raw = readField(value, field);
  if (raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new Error(`Invalid type for field: ${field}`);
  }
  return raw;
}

function expectNullableNumber(field: string, value: unknown): number | null {
  const raw = readField(value, field);
  if (raw === null) {
    return null;
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new Error(`Invalid type for field: ${field}`);
  }
  return raw;
}

function validateChangeString(change: string): void {
  if (change.length === 0) {
    throw new Error('change must be non-empty');
  }
  if (change.length > 200) {
    throw new Error('change must be at most 200 characters');
  }
  if (change.includes('\n') || change.includes('\r')) {
    throw new Error('change must not contain newlines');
  }
}

function readField(value: unknown, field: string): unknown {
  if (value === null || typeof value !== 'object') {
    throw new Error(`Missing field: ${field}`);
  }
  if (!(field in value)) {
    throw new Error(`Missing field: ${field}`);
  }
  return Reflect.get(value, field);
}
