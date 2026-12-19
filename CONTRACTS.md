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
