import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { runCommand, type CommandRequest, type CommandRunner } from "../../src/worker/process.js";

const folders: string[] = [];

export async function tempFolder(): Promise<string> {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), "worker-test-")));
  folders.push(folder);
  return folder;
}

export async function removeTempFolders(): Promise<void> {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export async function writeFiles(root: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runCommand({ executable: "git", args, cwd, timeoutMs: 60_000 });
  if (result.status !== "ok") throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

export interface FakeProgram {
  readonly run: CommandRunner;
  readonly requests: CommandRequest[];
}

/** Runs a Node script in place of the requested program, through the real runner. */
export async function fakeProgram(source: string): Promise<FakeProgram> {
  const script = path.join(await tempFolder(), "fake.mjs");
  await writeFile(script, source);
  const requests: CommandRequest[] = [];
  return {
    requests,
    run: (request): ReturnType<CommandRunner> => {
      requests.push(request);
      return runCommand({ ...request, executable: process.execPath, args: [script, ...request.args] });
    }
  };
}
