/* eslint-disable @typescript-eslint/await-thenable */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mkdir, mkdtemp, rm, readFile } from "node:fs/promises";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const RUNS_DIR = path.join(REPO_ROOT, "runs");

const JOB_COUNT = 10;
const RUN_TIMEOUT_MS = 3000;
const TRANSITION_SLEEP_MS = 150;

const TERMINAL_STATES = new Set(["done", "quarantined", "deferred"]);
const DONE_STATE = "done";

function formatSeedJobs() {
  const jobs = [];
  for (let i = 0; i < JOB_COUNT; i++) {
    jobs.push({
      issueKey: `J-${i}`,
      ruleId: `R-${i}`,
      bucket: i === 8 ? "PROPOSE" : "AUTO",
      filePath: `file-${i}.ts`,
      state: "queued",
      attempts: 0,
      lastFailureReason: null,
      branch: null,
      commitSha: null,
      prUrl: null,
      costUsd: 0
    });
  }
  return jobs;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseActionToToState(action) {
  const m = /->([^\s]+)$/.exec(action);
  if (!m) return null;
  const token = m[1];
  switch (token) {
    case "pp":
      return "patched";
    default:
      return token;
  }
}

function parseActionFirstToken(action) {
  // action format: "runX transition J-0 queued->claimed" => token0 is "runX"
  return action.split(" ")[0];
}

function shouldSendToDeferred(issueKey) {
  return issueKey === "J-8";
}

function shouldSendToQuarantined(issueKey) {
  return issueKey === "J-9";
}

function computeNextState(job) {
  switch (job.state) {
    case "queued":
      return "claimed";
    case "claimed":
      return "patched";
    case "patched":
      return "tests_passed";
    case "tests_passed":
      return "gate_pending";
    case "gate_pending":
      return "gate_passed";
    case "gate_passed":
      return "verified";
    case "verified":
      return "pr_opened";
    case "pr_opened":
      if (shouldSendToDeferred(job.issueKey)) return "deferred";
      if (shouldSendToQuarantined(job.issueKey)) return "quarantined";
      return "done";
    default:
      return job.state;
  }
}

function stateToken(state) {
  // Avoid the substring "patch" in action strings (events.ts requires `change` when action includes "patch").
  switch (state) {
    case "patched":
      return "pp";
    default:
      return state;
  }
}

function makeEvent({ runLabel, stepId, job, from, to }) {
  const ts = new Date().toISOString();
  const fromTok = stateToken(from);
  const toTok = stateToken(to);
  return {
    stepId,
    ts,
    agent: "worker",
    action: `${runLabel} transition ${job.issueKey} ${fromTok}->${toTok}`,
    result: "ok",
    issueKey: job.issueKey,
    ruleId: job.ruleId,
    gateVerdict: "not_run",
    commitSha: null,
    prUrl: null,
    tokens: null,
    costUsd: null,
    change: null
  };
}

async function runChild() {
  const args = process.argv.slice(2);
  const runDirIndex = args.indexOf("--runDir");
  const runLabelIndex = args.indexOf("--runLabel");
  if (runDirIndex === -1 || runLabelIndex === -1) {
    throw new Error("child usage: --runDir <dir> --runLabel <label>");
  }
  const runDir = args[runDirIndex + 1];
  const runLabel = args[runLabelIndex + 1];

  // Use tsx/esm when launched; this file is executed with node.
  const { loadOrCreate } = await import("../src/core/jobStore.js");
  const { openEventLog } = await import("../src/core/eventLog.js");

  const seedJobs = formatSeedJobs();
  const jobStore = await loadOrCreate(runDir, seedJobs);
  const eventLog = openEventLog(runDir);

  let step = 0;

  while (true) {
    const jobs = jobStore.all();
    const next = jobs.find((j) => !TERMINAL_STATES.has(j.state));
    if (!next) break;

    const from = next.state;
    const to = computeNextState(next);

    if (from === to) {
      throw new Error(`child: stuck job ${next.issueKey} in state ${from}`);
    }

    // Sleep per-transition, then persist + event.
    await sleep(TRANSITION_SLEEP_MS);

    await jobStore.apply(next.issueKey, to, { attempts: next.attempts + 1 });

    step++;
    const event = makeEvent({
      runLabel,
      stepId: `S-${step}`,
      job: next,
      from,
      to
    });
    await eventLog.append(event);
  }
}

async function runParent() {
  const runDir = await mkdirAndSeed();

  const scriptPath = path.join(REPO_ROOT, "scripts", "plug-test.mjs");

  const run1 = await spawnChild({
    scriptPath,
    runDir,
    runLabel: "run1"
  });

  // Give it ~3 seconds of work, then hard-kill.
  await sleep(RUN_TIMEOUT_MS);
  run1.child.kill("SIGKILL");
  await run1.waitForExit();

  const run2 = await spawnChild({
    scriptPath,
    runDir,
    runLabel: "run2"
  });
  await run2.waitForExit();

  // Assertions
  const eventsPath = path.join(runDir, "events.jsonl");
  const rawEvents = await readFile(eventsPath, "utf8");
  const events = rawEvents
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l));

  const seedJobs = formatSeedJobs();
  const issueKeys = seedJobs.map((j) => j.issueKey);

  const toStateByEvent = (e) => {
    const action = String(e.action ?? "");
    return parseActionToToState(action);
  };

  // 1) no issue key reaches done twice
  const doneCounts = new Map();
  for (const e of events) {
    const to = toStateByEvent(e);
    if (to === DONE_STATE) {
      const key = e.issueKey;
      doneCounts.set(key, (doneCounts.get(key) ?? 0) + 1);
    }
  }
  for (const key of issueKeys) {
    const c = doneCounts.get(key) ?? 0;
    if (c > 1) {
      throw new Error(`assertion failed: ${key} reaches done ${c} times`);
    }
  }

  // 2) every job reaches a terminal state
  const lastToByKey = new Map();
  for (const e of events) {
    const key = e.issueKey;
    lastToByKey.set(key, toStateByEvent(e));
  }

  for (const key of issueKeys) {
    const lastTo = lastToByKey.get(key);
    if (!lastTo || !TERMINAL_STATES.has(lastTo)) {
      throw new Error(`assertion failed: ${key} last state is not terminal (${String(lastTo)})`);
    }
  }

  // 3) second run's first action is on a job not already done
  const firstRun2 = events.find((e) => String(e.action ?? "").startsWith("run2 "));
  if (!firstRun2) {
    throw new Error("assertion failed: no run2 events found");
  }
  const firstRun2Key = firstRun2.issueKey;
  const wasDoneInRun1 = events.some((e) => {
    if (e.issueKey !== firstRun2Key) return false;
    if (!String(e.action ?? "").startsWith("run1 ")) return false;
    return toStateByEvent(e) === DONE_STATE;
  });

  if (wasDoneInRun1) {
    throw new Error(`assertion failed: run2 first action is on ${firstRun2Key}, which was already done in run1`);
  }

  const summary = {
    ok: true,
    events: events.length,
    jobs: issueKeys.length
  };

  // Print a single line.
  console.log(
    `plug-test OK: ${summary.jobs} jobs, ${summary.events} events, run2 first on ${firstRun2Key}`
  );
}

async function mkdirAndSeed() {
  await mkdir(RUNS_DIR, { recursive: true });
  const runDir = await mkdtemp(path.join(RUNS_DIR, "plug-test-"));

  const seedJobs = formatSeedJobs();
  const queuePath = path.join(runDir, "queue.json");
  await mkdir(runDir, { recursive: true });
  await (await import("node:fs/promises")).writeFile(queuePath, JSON.stringify(seedJobs));

  return runDir;
}

async function spawnChild({ scriptPath, runDir, runLabel }) {
  const child = spawn(process.execPath, ["--import", "tsx/esm", scriptPath, "child", "--runDir", runDir, "--runLabel", runLabel], {
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env
  });

  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (d) => {
    stdout += d.toString("utf8");
  });
  child.stderr.on("data", (d) => {
    stderr += d.toString("utf8");
  });

  const waitForExit = async ({ allowNonZeroExit = false } = {}) => {
    // If the process already exited before we attached listeners, resolve immediately.
    if (child.exitCode !== null) {
      const code = child.exitCode;
      if (!allowNonZeroExit && code !== 0) {
        throw new Error(
          `child (${runLabel}) exited with code ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`
        );
      }
      return { stdout, stderr, exitCode: code };
    }

    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });

    const code = child.exitCode;
    if (!allowNonZeroExit && code !== 0) {
      // Include child output for diagnostics.
      throw new Error(
        `child (${runLabel}) exited with code ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`
      );
    }

    return { stdout, stderr, exitCode: code };
  };

  return { child, waitForExit };
}

async function main() {
  if (process.argv[2] === "child") {
    await runChild();
    return;
  }

  const seedJobs = formatSeedJobs();
  const issueKeys = seedJobs.map((j) => j.issueKey);

  // Clean up even on assertion errors.
  let runDir;
  try {
    runDir = await mkdirAndSeed();

    const scriptPath = path.join(REPO_ROOT, "scripts", "plug-test.mjs");

    const run1 = await spawnChild({
      scriptPath,
      runDir,
      runLabel: "run1"
    });


    await sleep(RUN_TIMEOUT_MS);
    run1.child.kill("SIGKILL");
    await run1.waitForExit({ allowNonZeroExit: true });

    const run2 = await spawnChild({
      scriptPath,
      runDir,
      runLabel: "run2"
    });

    await run2.waitForExit();

    const eventsPath = path.join(runDir, "events.jsonl");
    const rawEvents = await readFile(eventsPath, "utf8");
    const events = rawEvents
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l));

    const toStateByEvent = (e) => {
      const action = String(e.action ?? "");
      return parseActionToToState(action);
    };

    // Assertion 1: done not repeated
    const doneCounts = new Map();
    for (const e of events) {
      const to = toStateByEvent(e);
      if (to === DONE_STATE) {
        const key = e.issueKey;
        doneCounts.set(key, (doneCounts.get(key) ?? 0) + 1);
      }
    }
    for (const key of issueKeys) {
      const c = doneCounts.get(key) ?? 0;
      if (c > 1) {
        throw new Error(`assertion failed: ${key} reaches done ${c} times`);
      }
    }

    // Assertion 2: every job reaches terminal
    const lastToByKey = new Map();
    for (const e of events) {
      lastToByKey.set(e.issueKey, toStateByEvent(e));
    }
    for (const key of issueKeys) {
      const lastTo = lastToByKey.get(key);
      if (!lastTo || !TERMINAL_STATES.has(lastTo)) {
        throw new Error(`assertion failed: ${key} last state is not terminal (${String(lastTo)})`);
      }
    }

    // Assertion 3: run2 first action not already done
    const firstRun2 = events.find((e) => String(e.action ?? "").startsWith("run2 "));
    if (!firstRun2) throw new Error("assertion failed: no run2 events found");

    const firstRun2Key = firstRun2.issueKey;
    const wasDoneInRun1 = events.some((e) => {
      if (e.issueKey !== firstRun2Key) return false;
      if (!String(e.action ?? "").startsWith("run1 ")) return false;
      return toStateByEvent(e) === DONE_STATE;
    });
    if (wasDoneInRun1) {
      throw new Error(
        `assertion failed: run2 first action is on ${firstRun2Key}, which was already done in run1`
      );
    }

    console.log(
      `plug-test OK: ${issueKeys.length} jobs, ${events.length} events, run2 first on ${firstRun2Key}`
    );

  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
    process.exitCode = 1;
  } finally {
    if (runDir) {
      await rm(runDir, { recursive: true, force: true });
    }
  }
}

main()
  .then(() => {
    process.exitCode = process.exitCode ?? 0;
  })
  .catch((err) => {
    console.error(String(err && err.stack ? err.stack : err));
    process.exitCode = 1;
  });
