import path from "node:path";

import { openEventLog } from "../core/eventLog.js";
import { isRecord, readJsonIfPresent } from "../core/jobStore.js";

export interface StoppedRun {
  readonly runId: string;
  readonly runDir: string;
}

/**
 * The run a stop interrupted, or null when there is nothing of it to report. `since` is when the
 * stopped process started: a finished run that recorded nothing after that is an earlier one.
 * A run marked finished may still lack its report, as that is written after the last step.
 */
export async function stoppedRun(dataDir: string, since: number): Promise<StoppedRun | null> {
  const pointer = await readJsonIfPresent(path.join(dataDir, "state", "current-run.json"));
  if (!isRecord(pointer) || typeof pointer.runId !== "string") return null;
  const runDir = path.join(dataDir, "runs", pointer.runId);
  const { events } = await openEventLog(runDir).read();
  const last = events.at(-1);
  if (last === undefined || (pointer.finished === true && Date.parse(last.ts) < since)) return null;
  return { runId: pointer.runId, runDir };
}

const nothingToReport = "Stopped before any step was recorded, so there is no new report. Any report linked here is from an earlier run.";

/** Has `write` report what the stopped run did, and says in one line what there now is. */
export async function reportStopped(dataDir: string, since: number, write: (run: StoppedRun) => Promise<void>): Promise<string> {
  const run = await stoppedRun(dataDir, since);
  if (run === null) return nothingToReport;
  await write(run);
  return `Report written for run ${run.runId}. If the run had not finished, starting again continues it.`;
}

/** The parts of `process` that interrupting needs. */
export interface Interruptible {
  once(signal: NodeJS.Signals, listener: () => void): unknown;
  uptime(): number;
  exit(code: number): unknown;
}

/**
 * Ctrl+C or a closed window: report what the log holds and leave at once, before the
 * interrupted Tirion run can be recorded as a failed attempt.
 */
export function onInterrupt(
  report: (since: number) => Promise<string>,
  say: (text: string) => void,
  host: Interruptible = process
): void {
  for (const signal of ["SIGINT", "SIGBREAK", "SIGHUP"] as const) {
    host.once(signal, () => {
      const since = Date.now() - host.uptime() * 1000;
      void report(since).then(say).finally(() => host.exit(130));
    });
  }
}
