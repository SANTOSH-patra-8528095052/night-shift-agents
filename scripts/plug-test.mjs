// Pull-the-plug test. A child process works through a queue using the real job store,
// event log and PR ledger. The parent hard-kills it at chosen points, restarts it, and
// then checks the files it left behind. GitHub is the only thing simulated: created PRs
// are lines in a file that survives the kills.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT), "..");
const CHILD_TIMEOUT_MS = 60_000;

const NIGHTS = ["2026-01-02", "2026-01-03"];
const KEYS = Array.from({ length: 10 }, (_, i) => `J-${i}`);
const RETRIED = "J-7"; // fails once, then succeeds
const DEFERRED = "J-8"; // the budget runs out before it starts
const QUARANTINED = "J-9"; // fails every time

// A night ends at pr_opened. A later run confirms the fix once the PR is merged.
const NIGHT_PATH = [
  "claimed",
  "patched",
  "tests_passed",
  "gate_pending",
  "gate_passed",
  "pr_opened"
];
const CONFIRM_PATH = ["verified", "done"];
const FULL_PATH = [...NIGHT_PATH, ...CONFIRM_PATH];
const IN_FLIGHT = FULL_PATH.filter((state) => state !== "pr_opened" && state !== "done");

// One kill per entry, in queue order. `state` is what queue.json must say afterwards.
const KILLS = [
  { key: "J-0", point: "claimed", state: "claimed" },
  { key: "J-0", point: "patched", state: "patched" },
  { key: "J-1", point: "pr-reserved", state: "tests_passed", unresolved: true, prs: 0 },
  { key: "J-2", point: "pr-created", state: "tests_passed", unresolved: true, prs: 1 },
  { key: "J-3", point: "pr-url-in-ledger", state: "tests_passed", prs: 1 },
  { key: "J-4", point: "gate_pending", state: "gate_pending", tearLog: true },
  { key: "J-5", point: "gate_passed", state: "gate_passed" }
];
const CONFIRM_KILL = { key: "J-0", point: "verified", state: "verified", confirm: true };

function filesFor(root, night) {
  const runDir = path.join(root, night);
  return {
    runDir,
    queue: path.join(runDir, "queue.json"),
    events: path.join(runDir, "events.jsonl"),
    ledger: path.join(root, "pr-ledger.json"),
    remote: path.join(root, "remote-prs.jsonl")
  };
}

async function readLines(file) {
  if (!existsSync(file)) return [];
  return (await readFile(file, "utf8")).split("\n").filter((line) => line !== "");
}

// ---------------------------------------------------------------- child

async function remotePrs(files) {
  return (await readLines(files.remote)).map((line) => JSON.parse(line));
}

async function findRemotePr(files, branch) {
  return (await remotePrs(files)).find((pr) => pr.branch === branch)?.url ?? null;
}

async function createRemotePr(files, branch) {
  const url = `https://example.test/pr/${(await remotePrs(files)).length + 1}`;
  await appendFile(files.remote, JSON.stringify({ branch, url }) + "\n");
  return url;
}

/** At the chosen point, tell the parent and do nothing more until it kills us. */
async function haltIfAt(haltAt, key, point) {
  if (haltAt !== `${key}:${point}`) return;
  process.stdout.write(`HALTED ${haltAt}\n`);
  await new Promise(() => setInterval(() => undefined, 1000));
}

async function openDraftPr({ files, ledger, store, haltAt }, job) {
  const key = job.issueKey;
  const record = ledger.get(key) ?? (await ledger.reserve(key));
  await haltIfAt(haltAt, key, "pr-reserved");

  let url = record.prUrl ?? (await findRemotePr(files, record.branch));
  url ??= await createRemotePr(files, record.branch);
  await haltIfAt(haltAt, key, "pr-created");

  await ledger.recordUrl(key, url);
  await haltIfAt(haltAt, key, "pr-url-in-ledger");

  if (job.prUrl === null) await store.recordPrOpened(key, url);
}

function nextMove(job, stateAfterFailure) {
  if (job.state === "queued") return job.issueKey === DEFERRED ? "deferred" : "claimed";
  const fails =
    job.state === "patched" &&
    (job.issueKey === QUARANTINED || (job.issueKey === RETRIED && job.attempts === 0));
  return fails ? stateAfterFailure(job) : FULL_PATH[FULL_PATH.indexOf(job.state) + 1];
}

function makeEvent(stepId, job, to) {
  const failed = to === "queued" || to === "quarantined";
  return {
    stepId,
    ts: new Date().toISOString(),
    agent: "worker",
    action: to === "patched" ? "patch file" : `enter ${to}`,
    result: failed ? "failed" : to === "deferred" ? "deferred" : "ok",
    issueKey: job.issueKey,
    ruleId: job.ruleId,
    gateVerdict: "not_run",
    commitSha: null,
    prUrl: job.prUrl,
    tokens: null,
    costUsd: null,
    change: to === "patched" ? `${job.filePath}: removed an unused import` : null
  };
}

async function runStep(context, job) {
  const { store, log, haltAt, stateAfterFailure } = context;
  const to = nextMove(job, stateAfterFailure);
  if (job.state === "tests_passed") await openDraftPr(context, job);

  const failed = to === "queued" || to === "quarantined";
  await store.apply(job.issueKey, to, failed ? { lastFailureReason: "tests failed" } : {});
  const saved = store.all().find((j) => j.issueKey === job.issueKey);
  await log.append(makeEvent(await log.nextStepId(), saved, to));
  await haltIfAt(haltAt, job.issueKey, to);
}

async function runChild([root, night, haltAt, mode]) {
  const { loadOrCreate } = await import("../src/core/jobStore.js");
  const { openEventLog } = await import("../src/core/eventLog.js");
  const { openPrLedger } = await import("../src/core/prLedger.js");
  const { stateAfterFailure } = await import("../src/core/jobState.js");

  const files = filesFor(root, night);
  const store = await loadOrCreate(files.runDir, KEYS.map(seedJob));
  const log = openEventLog(files.runDir);
  const ledger = await openPrLedger(files.ledger);

  // What the worker must do on boot: settle PRs that may exist without a saved URL.
  for (const { issueKey, branch } of ledger.unresolved()) {
    const url = await findRemotePr(files, branch);
    if (url !== null) await ledger.recordUrl(issueKey, url);
  }

  const context = { files, store, log, ledger, haltAt, stateAfterFailure };
  // In confirm mode every PR counts as merged and every issue as gone from main.
  const toConfirm = () => (mode === "confirm" ? store.awaitingConfirmation()[0] : undefined);
  for (;;) {
    const job = store.resumable()[0] ?? toConfirm() ?? store.claimNext();
    if (job === null) return;
    await runStep(context, job);
  }
}

function seedJob(issueKey) {
  return {
    issueKey,
    ruleId: "rule-1",
    bucket: "AUTO",
    filePath: `src/${issueKey}.ts`,
    state: "queued",
    attempts: 0,
    lastFailureReason: null,
    branch: null,
    commitSha: null,
    prUrl: null,
    costUsd: 0
  };
}

// ---------------------------------------------------------------- parent

/** Runs a child. With haltAt, kills it there; without, lets it finish. */
function runProcess(root, night, { haltAt = "", confirm = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx/esm", SCRIPT, "child", root, night, haltAt, confirm ? "confirm" : "work"],
      { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] }
    );
    let output = "";
    let halted = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), CHILD_TIMEOUT_MS);

    child.stdout.on("data", (data) => {
      output += data;
      if (haltAt !== "" && !halted && output.includes(`HALTED ${haltAt}\n`)) {
        halted = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr.on("data", (data) => {
      output += data;
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, halted, output });
    });
  });
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function killAt(root, night, kill) {
  const name = `${kill.key}:${kill.point}`;
  const files = filesFor(root, night);
  const run = await runProcess(root, night, { haltAt: name, confirm: kill.confirm });
  assert.ok(run.halted, `${name}: child never got there\n${run.output}`);
  assert.equal(run.signal, "SIGKILL", `${name}: child was not killed`);

  // The kill landed mid-job: this job, and only this one, is in flight on disk.
  const inFlight = (await readJson(files.queue)).filter((j) => IN_FLIGHT.includes(j.state));
  assert.deepEqual(inFlight.map((j) => [j.issueKey, j.state]), [[kill.key, kill.state]], name);

  if (kill.prs !== undefined) {
    const created = (await remotePrs(files)).filter((pr) => pr.branch.endsWith(`/${kill.key}`));
    assert.equal(created.length, kill.prs, `${name}: PRs on the remote`);
    const record = (await readJson(files.ledger)).find((r) => r.issueKey === kill.key);
    assert.equal(record.prUrl === null, kill.unresolved === true, `${name}: ledger state`);
  }

  if (kill.tearLog) {
    const lines = await readLines(files.events);
    await appendFile(files.events, `{"stepId":"S-${lines.length + 1}","ts":"2026-`);
  }
}

function expectedPath(key, confirmed = false) {
  const shipped = confirmed ? FULL_PATH : NIGHT_PATH;
  if (key === DEFERRED) return ["deferred"];
  if (key === RETRIED) return ["claimed", "patched", "queued", ...shipped];
  if (key === QUARANTINED) {
    return ["claimed", "patched", "queued", "claimed", "patched", "quarantined"];
  }
  return shipped;
}

async function checkNight(root, night, { tornLines = 0, confirmed = false } = {}) {
  const files = filesFor(root, night);
  const events = [];
  let torn = 0;
  for (const line of await readLines(files.events)) {
    try {
      events.push(JSON.parse(line));
    } catch {
      torn++;
    }
  }
  assert.equal(torn, tornLines, `${night}: torn lines`);

  // Exact paths: a repeated, lost or reordered step all fail here.
  for (const key of KEYS) {
    const steps = events
      .filter((e) => e.issueKey === key)
      .map((e) => (e.action === "patch file" ? "patched" : e.action.replace("enter ", "")));
    assert.deepEqual(steps, expectedPath(key, confirmed), `${night}: steps of ${key}`);
  }

  const ids = events.map((e) => Number(e.stepId.slice(2)));
  assert.equal(new Set(ids).size, ids.length, `${night}: a step id repeats`);
  assert.deepEqual(ids, ids.toSorted((a, b) => a - b), `${night}: step ids go backwards`);

  for (const job of await readJson(files.queue)) {
    const last = expectedPath(job.issueKey, confirmed).at(-1);
    assert.equal(job.state, last, `${night}: ${job.issueKey}`);
  }
  return events.length;
}

async function checkPrs(root) {
  const files = filesFor(root, NIGHTS[0]);
  const shipped = KEYS.filter((key) => expectedPath(key).at(-1) === "pr_opened");
  const prs = await remotePrs(files);
  assert.deepEqual(
    prs.map((pr) => pr.branch),
    shipped.map((key) => `night-shift/${key}`),
    "every shipped key has exactly one PR"
  );
  const ledger = await readJson(files.ledger);
  assert.deepEqual(ledger.map((r) => r.prUrl), prs.map((pr) => pr.url), "ledger matches remote");
  for (const night of NIGHTS) {
    const jobs = (await readJson(filesFor(root, night).queue)).filter((j) => j.prUrl !== null);
    assert.deepEqual(jobs.map((j) => j.prUrl), prs.map((pr) => pr.url), `${night}: queue URLs`);
  }
  return prs.length;
}

async function runToEnd(root, night, confirm = false) {
  const run = await runProcess(root, night, { confirm });
  assert.equal(run.code, 0, `${night}: child failed\n${run.output}`);
}

async function main() {
  const root = await mkdtemp(path.join(os.tmpdir(), "night-shift-plug-test-"));
  try {
    for (const kill of KILLS) {
      await killAt(root, NIGHTS[0], kill);
    }
    await runToEnd(root, NIGHTS[0]);
    await checkNight(root, NIGHTS[0], { tornLines: 1 });

    // The next night fetches the same issues into a new folder: still no second PR.
    await runToEnd(root, NIGHTS[1]);
    await checkNight(root, NIGHTS[1]);

    // Later the PRs are merged. Confirming them survives a kill too, and opens nothing.
    await killAt(root, NIGHTS[0], CONFIRM_KILL);
    await runToEnd(root, NIGHTS[0], true);
    const steps = await checkNight(root, NIGHTS[0], { tornLines: 1, confirmed: true });
    const prs = await checkPrs(root);

    console.log(
      `plug-test OK: ${KEYS.length} jobs, ${KILLS.length + 1} kills mid-job, ${steps} steps, ` +
        `none repeated, ${prs} PRs across ${NIGHTS.length} nights`
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await (process.argv[2] === "child" ? runChild(process.argv.slice(3)) : main());
