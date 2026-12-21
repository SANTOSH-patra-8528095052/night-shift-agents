import { spawn, type ChildProcess } from "node:child_process";

import type { ModeName } from "../core/budget.js";
import { killTree, redactSecrets } from "../worker/process.js";

export interface Runner {
  running(): boolean;
  /** False when a run started here is still working. */
  /** An empty model lets the mode pick. */
  start(mode: ModeName, hours: 0 | 6, model: string): boolean;
  /** Stops the process tree. The night can be resumed, as after a pulled plug. */
  stop(): void;
  output(): string;
}

const keptCharacters = 4000;

/** A stopped process cannot write its own report, so it is written here. */
async function reportAfterStop(afterStop: () => Promise<void>, add: (text: string) => void): Promise<void> {
  add("Stopped. Writing the report of what was done...\n");
  try {
    await afterStop();
    add("Report ready. Start again to continue the run.\n");
  } catch (error) {
    add(`Could not write the report: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/** Starts the same command a terminal would, one at a time and without a shell. */
export function createRunner(
  command: (mode: ModeName, hours: 0 | 6, model: string) => readonly [string, ...string[]],
  cwd: string,
  afterStop: () => Promise<void> = () => Promise.resolve()
): Runner {
  let child: ChildProcess | null = null;
  let stopping = false;
  let output = "";
  const add = (chunk: Buffer | string): void => {
    output = (output + String(chunk)).slice(-keptCharacters);
  };
  // The runner stays busy until a stopped run has its report.
  const ended = async (code: number | null): Promise<void> => {
    add(`Ended with exit code ${String(code)}\n`);
    if (stopping) await reportAfterStop(afterStop, add);
    child = null;
  };
  return {
    running: () => child !== null,
    start(mode: ModeName, hours: 0 | 6, model: string): boolean {
      if (child !== null) return false;
      stopping = false;
      const [file, ...args] = command(mode, hours, model);
      const started = spawn(file, args, { cwd, shell: false, windowsHide: true, detached: process.platform !== "win32" });
      child = started;
      output = "";
      started.stdout.on("data", add);
      started.stderr.on("data", add);
      started.on("error", (error) => {
        add(`Could not start: ${error.message}\n`);
        child = null;
      });
      started.on("close", (code) => {
        void ended(code);
      });
      return true;
    },
    stop(): void {
      if (child === null) return;
      stopping = true;
      killTree(child);
    },
    output: () => redactSecrets(output)
  };
}
