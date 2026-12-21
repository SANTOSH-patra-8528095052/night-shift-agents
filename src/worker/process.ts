import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

export type Environment = Readonly<Record<string, string | undefined>>;

export interface CommandRequest {
  /** An absolute path, or a bare name that is looked up on PATH only. */
  readonly executable: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly input?: string;
  /** Replaces the inherited environment when given. */
  readonly env?: Environment;
  /** Limit for each output stream. The end of the output is kept. */
  readonly maxOutputBytes?: number;
}

export type CommandStatus = "ok" | "non_zero" | "timed_out" | "spawn_failed";

export interface CommandResult {
  readonly status: CommandStatus;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
}

export type CommandRunner = (request: CommandRequest) => Promise<CommandResult>;

interface Invocation {
  readonly file: string;
  readonly prefix: readonly string[];
}

interface OutputBuffer {
  add(chunk: Buffer): void;
  text(): string;
  isTruncated(): boolean;
}

const defaultMaxOutputBytes = 1024 * 1024;
const killGraceMs = 5000;
const isWindows = process.platform === "win32";
const secretNamePattern = /token|secret|passw|credential|api_?key|private_?key|access_?key|webhook/i;
const secretTextPatterns = [
  /\bgh[a-z]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_\w{20,}/g,
  /\bsk-[\w-]{20,}/g,
  /\bsq[a-z]_[A-Za-z0-9]{20,}/g
];

/** Copies an environment without variables whose names look like credentials. */
export function withoutSecrets(env: Environment): Environment {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !secretNamePattern.test(name)));
}

/** Masks credential values and well-known token formats in text. */
export function redactSecrets(text: string, env: Environment = process.env): string {
  let result = text;
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value.length >= 8 && secretNamePattern.test(name)) {
      result = result.replaceAll(value, "[redacted]");
    }
  }
  for (const pattern of secretTextPatterns) {
    result = result.replace(pattern, "[redacted]");
  }
  return result.replace(/:\/\/[^\s/@]{1,500}@/g, "://[redacted]@");
}

function isFile(candidate: string): boolean {
  return existsSync(candidate) && statSync(candidate).isFile();
}

function searchPath(fileNames: readonly string[], env: Environment): string | null {
  const value = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  const folders = value.split(path.delimiter).filter((folder) => path.isAbsolute(folder));
  const candidates = folders.flatMap((folder) => fileNames.map((name) => path.join(folder, name)));
  return candidates.find(isFile) ?? null;
}

/** Node cannot start npm.cmd without a shell, so run npm's script with Node. */
function resolveNodeTool(name: string, env: Environment): Invocation | null {
  const shim = searchPath([`${name}.cmd`], env);
  const folders = [path.dirname(process.execPath)];
  if (shim !== null) folders.unshift(path.dirname(shim));
  const script = folders
    .map((folder) => path.join(folder, "node_modules", "npm", "bin", `${name}-cli.js`))
    .find(isFile);
  return script === undefined ? null : { file: process.execPath, prefix: [script] };
}

function resolveExecutable(executable: string, env: Environment): Invocation | null {
  if (isWindows && (executable === "npm" || executable === "npx")) {
    return resolveNodeTool(executable, env);
  }
  if (isWindows && /\.(?:cmd|bat)$/i.test(executable)) return null;
  if (path.isAbsolute(executable)) return { file: executable, prefix: [] };
  // A relative path could start a program planted in the target repository.
  if (/[\\/]/.test(executable)) return null;
  const names = isWindows ? [`${executable}.exe`, executable] : [executable];
  const file = searchPath(names, env);
  return file === null ? null : { file, prefix: [] };
}

function createOutputBuffer(limit: number): OutputBuffer {
  let data = Buffer.alloc(0);
  let truncated = false;
  return {
    add(chunk: Buffer): void {
      const joined = Buffer.concat([data, chunk]);
      truncated ||= joined.length > limit;
      data = joined.subarray(Math.max(0, joined.length - limit));
    },
    text: () => data.toString("utf8"),
    isTruncated: () => truncated
  };
}

export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (isWindows) {
    const systemRoot = process.env.SystemRoot ?? String.raw`C:\Windows`;
    const taskkill = path.join(systemRoot, "System32", "taskkill.exe");
    const killer = spawn(taskkill, ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true
    });
    const killDirectly = (): void => {
      child.kill("SIGKILL");
    };
    killer.on("error", killDirectly);
    killer.on("exit", killDirectly);
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function spawnFailure(message: string): CommandResult {
  return { status: "spawn_failed", exitCode: null, stdout: "", stderr: message, truncated: false };
}

function startChild(invocation: Invocation, request: CommandRequest, env: Environment): ChildProcess {
  return spawn(invocation.file, [...invocation.prefix, ...request.args], {
    cwd: request.cwd,
    env: { ...env },
    shell: false,
    windowsHide: true,
    detached: !isWindows,
    stdio: [request.input === undefined ? "ignore" : "pipe", "pipe", "pipe"]
  });
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error ? String(error.code) : "unknown error";
}

function collect(child: ChildProcess, request: CommandRequest): Promise<CommandResult> {
  const limit = request.maxOutputBytes ?? defaultMaxOutputBytes;
  const stdout = createOutputBuffer(limit);
  const stderr = createOutputBuffer(limit);
  child.stdout?.on("data", (chunk: Buffer) => { stdout.add(chunk); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr.add(chunk); });
  // The child may exit before reading its input; its exit code reports that.
  child.stdin?.on("error", () => undefined);
  child.stdin?.end(request.input);

  return new Promise((resolve) => {
    let timedOut = false;
    let grace: NodeJS.Timeout | undefined;
    const finish = (status: CommandStatus, exitCode: number | null): void => {
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({
        status,
        exitCode,
        stdout: stdout.text(),
        stderr: stderr.text(),
        truncated: stdout.isTruncated() || stderr.isTruncated()
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        finish("timed_out", null);
      }, killGraceMs);
    }, request.timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      clearTimeout(grace);
      resolve(spawnFailure(`Could not start the program: ${errorCode(error)}`));
    });
    child.once("close", (code) => {
      if (timedOut) finish("timed_out", null);
      else finish(code === 0 ? "ok" : "non_zero", code);
    });
  });
}

/**
 * Runs one program without a shell. Never rejects: every outcome is a result.
 * On timeout the whole process tree is stopped.
 */
export const runCommand: CommandRunner = async (request) => {
  const env = request.env ?? process.env;
  if (!Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0 || request.timeoutMs > 2 ** 31 - 1) {
    return spawnFailure("The timeout is not valid");
  }
  const invocation = resolveExecutable(request.executable, env);
  if (invocation === null) return spawnFailure("The program was not found or cannot run without a shell");
  try {
    return await collect(startChild(invocation, request, env), request);
  } catch (error) {
    return spawnFailure(`Could not start the program: ${errorCode(error)}`);
  }
};
