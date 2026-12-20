// Pull-the-plug test. A child process runs the real night shift (Omega agents and
// workflow, checkpoints, job store, PR ledger, git). The parent lets it hard-kill itself
// at every job state, restarts it, and then checks that nothing was done twice.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runNight } from "../src/agents/night.js";
import { openEventLog } from "../src/core/eventLog.js";
import type { AgentEvent } from "../src/core/events.js";
import { createWorld, fakePullRequests, projectDir } from "../test/agents/world.js";

const script = fileURLToPath(import.meta.url);
const night = "2026-01-02";
const kills = [
  "handoff", "claim", "tirion-running", "patch", "test",
  "publish:pr-reserved", "publish:pr-created", "publish", "gate", "ready"
];
const oncePerIssue = ["hand off", "claim job", "patch file", "test change", "push commit", "check gate", "mark ready"];

function pullThePlug(): Promise<never> {
  process.kill(process.pid, "SIGKILL");
  return new Promise<never>(() => undefined);
}

async function child(root: string, killAt: string, today: string): Promise<void> {
  const crashPoint = async (name: string): Promise<void> => {
    if (name === killAt) await pullThePlug();
  };
  const world = await createWorld(root, { today, duringTirion: () => crashPoint("tirion-running") });
  await runNight({ ...world, projectDir, mode: "balanced", hours: 0, everyMinutes: 30, crashPoint });
}

interface Exit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly output: string;
}

function start(root: string, killAt: string, today = night): Promise<Exit> {
  const args = ["--import", "tsx", script, "child", root, killAt, today];
  return new Promise((resolve, reject) => {
    const running = spawn(process.execPath, args, { cwd: projectDir, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const collect = (data: Buffer): void => {
      output += data.toString();
    };
    running.stdout.on("data", collect);
    running.stderr.on("data", collect);
    running.once("error", reject);
    running.once("close", (code, signal) => {
      resolve({ code, signal, output });
    });
  });
}

async function readEvents(root: string, date: string): Promise<AgentEvent[]> {
  return (await openEventLog(path.join(root, "runs", date)).read()).events;
}

async function checkFirstNight(root: string): Promise<number> {
  const events = await readEvents(root, night);
  const shipped = ["ISSUE-alpha", "ISSUE-beta"];
  for (const key of shipped) {
    for (const action of oncePerIssue) {
      const count = events.filter((event) => event.issueKey === key && event.action === action).length;
      assert.equal(count, 1, `${key}: "${action}" happened ${String(count)} times`);
    }
  }
  const prs = await fakePullRequests(root);
  assert.deepEqual(prs.map((pr) => pr.branch), shipped.map((key) => `night-shift/${key}`), "one PR per fixed issue");
  assert.ok(prs.every((pr) => !pr.isDraft), "every PR was marked ready");
  const calls = (await readFile(path.join(root, "tirion-calls.log"), "utf8")).trim().split("\n");
  // The one kill that lands while Tirion is running must repeat that unfinished call.
  assert.equal(calls.length, shipped.length + 1, "only the interrupted Tirion run was repeated");
  const resumes = events.filter((event) => event.action === "resume run").length;
  assert.equal(resumes, kills.length, "each restart resumed the same run");
  return events.length;
}

async function main(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "night-shift-plug-test-"));
  try {
    for (const point of kills) {
      const exit = await start(root, point);
      assert.notEqual(exit.code, 0, `${point}: the process was never killed\n${exit.output}`);
      console.log(`pulled the plug at ${point}`);
    }
    const last = await start(root, "");
    assert.equal(last.code, 0, `the final restart failed\n${last.output}`);
    const steps = await checkFirstNight(root);
    // The next night sees the same issues and must open nothing new.
    const next = await start(root, "", "2026-01-03");
    assert.equal(next.code, 0, `the second night failed\n${next.output}`);
    assert.equal((await fakePullRequests(root)).length, 2, "no second PR on a later night");
    console.log(
      `plug-test OK: ${String(kills.length)} kills, ${String(steps)} events, no finished step repeated, ` +
        "2 PRs across 2 nights (SonarQube, GitHub and Tirion are fakes; git and Omega are real)"
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

const [mode, root = "", killAt = "", today = night] = process.argv.slice(2);
await (mode === "child" ? child(root, killAt, today) : main());
