import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { loadConfig, type NightConfig } from "./agents/config.js";
import { runDirFor, type NightServices } from "./agents/context.js";
import { runNight } from "./agents/night.js";
import { isModeName } from "./core/budget.js";
import { openEventLog } from "./core/eventLog.js";
import { notifyDiscord } from "./report/discord.js";
import { buildReport } from "./report/model.js";
import { writeReport } from "./report/write.js";
import { createSonarClient } from "./sonar/client.js";
import { createGitOps } from "./worker/gitOps.js";
import { runCommand } from "./worker/process.js";
import { createPullRequests } from "./worker/pullRequests.js";
import { runTests } from "./worker/testRunner.js";
import { createTirionRunner } from "./worker/tirionRunner.js";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const usage = `Usage:
  npm run night -- [--mode thrifty|balanced|overdrive] [--hours 6] [--every 30] [--config file] [--data folder]
  npm run report -- <run date> [--data folder]
`;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** A folder given on the command line: absolute, with no parent steps or control characters. */
function safeFolder(raw: string): string {
  if (/[\p{Cc}]/u.test(raw) || raw.split(/[\\/]/).includes("..")) throw new Error(`Not a safe folder: ${raw}`);
  return path.resolve(raw);
}

async function ensureClone(config: NightConfig, repoDir: string): Promise<void> {
  if (existsSync(path.join(repoDir, ".git"))) return;
  await mkdir(path.dirname(repoDir), { recursive: true });
  const cloned = await runCommand({
    executable: "git",
    args: ["clone", "--quiet", config.target.remoteUrl, repoDir],
    cwd: path.dirname(repoDir),
    timeoutMs: 300_000
  });
  if (cloned.status !== "ok") throw new Error(`Cannot clone the target repository: ${cloned.stderr}`);
}

function createServices(config: NightConfig, repoDir: string): NightServices {
  return {
    // The token is optional: both projects are public. It is read from the environment only.
    sonar: createSonarClient(config.sonar.url, process.env.SONAR_TOKEN || null),
    git: createGitOps({ targetRepoDir: repoDir, remoteUrl: config.target.remoteUrl }),
    prs: createPullRequests({ ghPath: config.ghPath, repository: config.target.repository, workingDir: repoDir }),
    tirion: createTirionRunner({ executable: config.tirion.executable }),
    runTests,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => new Date()
  };
}

function readNumber(text: string, name: string): number {
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} must be a number, not ${text}`);
  return value;
}

function parseCli(argv: string[]): ReturnType<typeof parseArgs<{ allowPositionals: true; options: typeof options }>> {
  return parseArgs({ args: argv, allowPositionals: true, options });
}

const options = {
  mode: { type: "string" },
  hours: { type: "string" },
  every: { type: "string" },
  config: { type: "string" },
  data: { type: "string" }
} as const;

async function report(dataDir: string, runId: string | undefined): Promise<void> {
  if (runId === undefined) throw new Error(usage);
  say(`Report written to ${await writeReport(runDirFor(dataDir, runId))}`);
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseCli(rest);
  const dataDir = safeFolder(values.data ?? projectDir);
  if (command === "report") return report(dataDir, positionals[0]);
  if (command !== "run") throw new Error(usage);
  const config = await loadConfig(path.resolve(values.config ?? path.join(projectDir, "config", "night.json")));
  const mode = values.mode ?? config.defaultMode;
  if (!isModeName(mode)) throw new Error(usage);
  const everyMinutes = readNumber(values.every ?? "30", "every");
  if (everyMinutes === 0) throw new Error("--every must be above zero");
  const repoDir = path.join(dataDir, "work", "target");
  await ensureClone(config, repoDir);
  say(`Night shift starting in ${mode} mode. Events are written under ${path.join(dataDir, "runs")}.`);
  const result = await runNight({
    config,
    services: createServices(config, repoDir),
    projectDir,
    dataDir,
    repoDir,
    mode,
    hours: readNumber(values.hours ?? "0", "hours"),
    everyMinutes
  });
  await finish(result.runId, result.runDir);
}

/** Renders the morning report, then the voicemail and the Discord message when they are set up. */
async function finish(runId: string, runDir: string): Promise<void> {
  const file = await writeReport(runDir, { model: "en_GB-alan-medium", lengthScale: 0.95, noiseW: 0.8 });
  say(`Run ${runId} finished. Report: ${file}`);
  const audio = existsSync(path.join(runDir, "report.mp3")) ? path.join(runDir, "report.mp3") : null;
  const { events, skippedLines } = await openEventLog(runDir).read();
  const sent = await notifyDiscord(process.env.DISCORD_WEBHOOK_URL, buildReport(runId, events, skippedLines), file, audio);
  say(`Discord: ${sent}${audio === null ? " (no voicemail audio: Piper is not installed)" : ""}`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
