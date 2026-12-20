import { stripVTControlCharacters } from "node:util";

import {
  redactSecrets,
  runCommand,
  withoutSecrets,
  type CommandResult,
  type CommandRunner
} from "./process.js";

export interface CommandSpec {
  readonly executable: string;
  readonly args: readonly string[];
}

export interface TestRequest {
  readonly repoDir: string;
  /** Null skips the install step. */
  readonly install: CommandSpec | null;
  readonly test: CommandSpec;
  /** Limit for each of the two commands. */
  readonly timeoutMs: number;
}

export type TestFailureReason = "command_failed" | "timed_out" | "could_not_start";

export type TestRunResult =
  | { readonly ok: true; readonly outputTail: string; readonly change: string }
  | {
      readonly ok: false;
      readonly phase: "install" | "test";
      readonly reason: TestFailureReason;
      readonly exitCode: number | null;
      readonly outputTail: string;
      readonly change: string;
    };

const tailLines = 20;
const tailCharacters = 2000;

/**
 * Splits an adapter command such as "npm ci" into a program and arguments.
 * Returns null for anything that would need a shell to interpret it.
 */
export function parseCommand(command: string): CommandSpec | null {
  if (!/^[\w@%+=:,./ -]+$/.test(command)) return null;
  const [executable, ...args] = command.split(" ").filter((part) => part !== "");
  return executable === undefined ? null : { executable, args };
}

function outputTail(result: CommandResult): string {
  const text = stripVTControlCharacters(redactSecrets(`${result.stdout}\n${result.stderr}`));
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.slice(-tailLines).join("\n").slice(-tailCharacters);
}

function failureReason(result: CommandResult): TestFailureReason {
  if (result.status === "timed_out") return "timed_out";
  return result.status === "spawn_failed" ? "could_not_start" : "command_failed";
}

function describeFailure(phase: "install" | "test", result: CommandResult): string {
  const name = phase === "install" ? "Install command" : "Test command";
  if (result.status === "timed_out") return `${name} timed out.`;
  if (result.status === "spawn_failed") return `${name} could not start.`;
  return `${name} failed with exit code ${String(result.exitCode ?? "unknown")}.`;
}

/** Runs install, then tests. Credentials are removed from the environment first. */
export async function runTests(
  request: TestRequest,
  run: CommandRunner = runCommand
): Promise<TestRunResult> {
  const env = { ...withoutSecrets(process.env), CI: "1" };
  const runPhase = (spec: CommandSpec): Promise<CommandResult> =>
    run({ ...spec, cwd: request.repoDir, timeoutMs: request.timeoutMs, env });
  const failed = (phase: "install" | "test", result: CommandResult): TestRunResult => ({
    ok: false,
    phase,
    reason: failureReason(result),
    exitCode: result.exitCode,
    outputTail: outputTail(result),
    change: describeFailure(phase, result)
  });

  if (request.install !== null) {
    const installed = await runPhase(request.install);
    if (installed.status !== "ok") return failed("install", installed);
  }
  const tested = await runPhase(request.test);
  if (tested.status !== "ok") return failed("test", tested);
  return { ok: true, outputTail: outputTail(tested), change: "Test command passed." };
}
