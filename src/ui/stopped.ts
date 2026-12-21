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
