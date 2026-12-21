import { spawn, type ChildProcess } from "node:child_process";

import type { ModeName } from "../core/budget.js";
import { killTree, redactSecrets } from "../worker/process.js";

export interface Runner {
  running(): boolean;
  /** False when a run started here is still working. */
  start(mode: ModeName, hours: 0 | 6): boolean;
  /** Stops the process tree. The night can be resumed, as after a pulled plug. */
  stop(): void;
  output(): string;
}

const keptCharacters = 4000;

/** Starts the same command a terminal would, one at a time and without a shell. */
export function createRunner(command: (mode: ModeName, hours: 0 | 6) => readonly [string, ...string[]], cwd: string): Runner {
  let child: ChildProcess | null = null;
  let output = "";
  const add = (chunk: Buffer | string): void => {
    output = (output + String(chunk)).slice(-keptCharacters);
  };
  return {
    running: () => child !== null,
    start(mode: ModeName, hours: 0 | 6): boolean {
      if (child !== null) return false;
      const [file, ...args] = command(mode, hours);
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
        add(`Ended with exit code ${String(code)}\n`);
        child = null;
      });
      return true;
    },
    stop(): void {
      if (child !== null) killTree(child);
    },
    output: () => redactSecrets(output)
  };
}
