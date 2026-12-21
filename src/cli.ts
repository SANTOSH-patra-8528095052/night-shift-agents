import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { loadConfig, type NightConfig } from "./agents/config.js";
import { withModels } from "./agents/models.js";
import { runDirFor, type NightServices } from "./agents/context.js";
import { runNight } from "./agents/night.js";
import { byRisk } from "./agents/planner.js";
import { loadAdapter } from "./core/adapter.js";
import { estimateFileTokens, isModeName } from "./core/budget.js";
import { loadCoverage } from "./core/coverage.js";
import { openEventLog } from "./core/eventLog.js";
import { readJsonIfPresent } from "./core/jobStore.js";
import { openPrLedger } from "./core/prLedger.js";
import { triage } from "./core/triage.js";
import { notifyDiscord } from "./report/discord.js";
import { buildReport } from "./report/model.js";
import type { Scenario } from "./report/modes.js";
import { writeReport } from "./report/write.js";
import { createSonarClient } from "./sonar/client.js";
import { reportLink, uiPort } from "./ui/link.js";
import { createRunner } from "./ui/runner.js";
import { createUiServer, type LatestRun } from "./ui/server.js";
import { createGitOps } from "./worker/gitOps.js";
import { runCommand } from "./worker/process.js";
import { createPullRequests } from "./worker/pullRequests.js";
import { runTests } from "./worker/testRunner.js";
import { readTirionModels, type TirionModels } from "./worker/tirionModels.js";
import { createTirionRunner } from "./worker/tirionRunner.js";
import { applySettings } from "./worker/settings.js";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const usage = `Usage:
  npm run night -- [--mode thrifty|balanced|overdrive] [--model id] [--hours 6] [--every 30] [--config file]
  npm run report -- <run date>
  npm run ui
`;

function say(text: string): void {
  process.stdout.write(`${text}\n`);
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
  model: { type: "string" },
  hours: { type: "string" },
  every: { type: "string" },
  config: { type: "string" }
} as const;

type CliValues = ReturnType<typeof parseCli>["values"];

const voice = { model: "en_GB-alan-medium", lengthScale: 0.95, noiseW: 0.8 };

function sayReport(runId: string, file: string): void {
  say(`Report: ${reportLink(runId)}  (opens while \`npm run ui\` is running)`);
  say(`File:   ${pathToFileURL(file).href}`);
}

async function report(dataDir: string, runId: string | undefined): Promise<void> {
  if (runId === undefined) throw new Error(usage);
  sayReport(runId, await writeReport(runDirFor(dataDir, runId), voice));
}

/**
 * Tonight's open issues, priced without changing anything: the clone and the coverage are
 * whatever the last run left, so this is safe while a night shift is working.
 */
async function openScenario(config: NightConfig): Promise<Scenario> {
  const repoDir = path.join(projectDir, "work", "target");
  await ensureClone(config, repoDir);
  const adapter = await loadAdapter(path.join(projectDir, "adapters"), repoDir);
  const coverage = await loadCoverage(repoDir, adapter.coverage);
  const ledger = await openPrLedger(path.join(projectDir, "state", "pr-ledger.json"));
  const open = await createServices(config, repoDir).sonar.fetchOpenIssues(config.sonar.projectKey);
  const sorted = open
    .filter((issue) => ledger.get(issue.key) === null)
    .map((issue) => ({
      filePath: issue.component,
      bucket: triage({
        issue,
        hasCoverage: coverage.hasCoverage(issue.component),
        sensitivePaths: adapter.sensitivePaths,
        ruleOverrides: adapter.ruleOverrides
      }).bucket
    }))
    .toSorted(byRisk);
  const jobs = [];
  for (const { bucket, filePath } of sorted) {
    if (bucket === "REFUSE") continue;
    jobs.push({ bucket, fileTokens: estimateFileTokens(await readFile(path.join(repoDir, filePath), "utf8")) });
  }
  const note = `${String(open.length)} open issues in SonarQube now, ${String(jobs.length)} safe to fix.`;
  return { note, jobs };
}

/** The last few things the current run wrote to its event log, and its report once there is one. */
async function latestRun(): Promise<LatestRun> {
  const pointer = await readJsonIfPresent(path.join(projectDir, "state", "current-run.json"));
  const runId = (pointer as { runId?: unknown } | undefined)?.runId;
  if (typeof runId !== "string") return { reportId: null, log: "No run yet." };
  const { events } = await openEventLog(runDirFor(projectDir, runId)).read();
  const lines = events.slice(-4).map((event) => `${event.stepId} ${event.change ?? event.action}`);
  const reportId = existsSync(path.join(runDirFor(projectDir, runId), "report.html")) ? runId : null;
  return { reportId, log: [`Run ${runId}:`, ...lines].join("\n") };
}

/** A run that was started and never finished, or null. */
async function unfinishedRun(): Promise<{ runId: string; runDir: string } | null> {
  const pointer = await readJsonIfPresent(path.join(projectDir, "state", "current-run.json"));
  const { runId, finished } = (pointer ?? {}) as { runId?: unknown; finished?: unknown };
  if (typeof runId !== "string" || finished === true) return null;
  const runDir = runDirFor(projectDir, runId);
  return existsSync(path.join(runDir, "events.jsonl")) ? { runId, runDir } : null;
}

/** Reports what a stopped run did. `full` adds the voicemail and Discord, which take longer. */
async function reportStopped(full: boolean): Promise<void> {
  const run = await unfinishedRun();
  if (run === null) return;
  if (full) await finish(run.runId, run.runDir);
  else sayReport(run.runId, await writeReport(run.runDir));
  say("The run had not finished. Run the same command again to continue it.");
}

/**
 * Ctrl+C or a closed window: write what the log holds and leave at once, before the
 * interrupted Tirion run can be recorded as a failed attempt.
 */
function reportOnInterrupt(): void {
  for (const signal of ["SIGINT", "SIGBREAK", "SIGHUP"] as const) {
    process.once(signal, () => {
      void reportStopped(false).finally(() => process.exit(130));
    });
  }
}

function serveUi(config: NightConfig, available: TirionModels | null): void {
  const cli = fileURLToPath(import.meta.url);
  const runner = createRunner(
    (mode, hours, model) => [
      process.execPath, ...process.execArgv, cli, "run", "--mode", mode, "--hours", String(hours),
      ...(model === "" ? [] : ["--model", model])
    ],
    projectDir,
    () => reportStopped(true)
  );
  const byMode = withModels(config, available);
  const tirion = available === null ? {} : {
    tirion: {
      provider: available.provider,
      models: available.models,
      withModel: (id: string): NightConfig => withModels(config, available, id)
    }
  };
  const server = createUiServer({
    modes: byMode.modes,
    rates: byMode.rates,
    ...tirion,
    runner,
    openScenario: () => openScenario(config),
    latest: latestRun,
    runsDir: path.join(projectDir, "runs")
  });
  server.on("error", (error) => {
    process.stderr.write(`Cannot open the control page on port ${String(uiPort)}: ${error.message}. Is it already running?\n`);
    process.exitCode = 1;
  });
  server.listen(uiPort, "127.0.0.1", () => { say(`Control page: http://127.0.0.1:${String(uiPort)}  (Ctrl+C to close)`); });
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseCli(rest);
  // Runs, state and the clone always live in this project, never in a folder from the command line.
  const dataDir = projectDir;
  const envFile = path.join(projectDir, ".env");
  applySettings(existsSync(envFile) ? await readFile(envFile, "utf8") : "");
  if (command === "report") return report(dataDir, positionals[0]);
  const config = await loadConfig(path.resolve(values.config ?? path.join(projectDir, "config", "night.json")));
  const available = await readTirionModels(config.tirion.executable, projectDir);
  if (command === "ui") {
    serveUi(config, available);
    return;
  }
  await night(command, withModels(config, available, values.model), values, dataDir);
}

async function night(command: string | undefined, config: NightConfig, values: CliValues, dataDir: string): Promise<void> {
  if (command !== "run") throw new Error(usage);
  const mode = values.mode ?? config.defaultMode;
  if (!isModeName(mode)) throw new Error(usage);
  const everyMinutes = readNumber(values.every ?? "30", "every");
  if (everyMinutes === 0) throw new Error("--every must be above zero");
  const repoDir = path.join(dataDir, "work", "target");
  await ensureClone(config, repoDir);
  say(`Night shift starting in ${mode} mode. Events are written under ${path.join(dataDir, "runs")}.`);
  reportOnInterrupt();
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
  const file = await writeReport(runDir, voice);
  say(`Run ${runId}: report ready.`);
  sayReport(runId, file);
  const audio = existsSync(path.join(runDir, "report.mp3")) ? path.join(runDir, "report.mp3") : null;
  const { events, skippedLines } = await openEventLog(runDir).read();
  const sent = await notifyDiscord(process.env.DISCORD_WEBHOOK_URL, buildReport(runId, events, skippedLines), reportLink(runId), audio);
  say(`Discord: ${sent}${audio === null ? " (no voicemail audio: Piper or ffmpeg is not available)" : ""}`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
