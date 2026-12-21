import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { stoppedRun } from "../../src/ui/stopped.js";
import { removeTempFolders, tempFolder } from "../worker/support.js";

afterEach(removeTempFolders, 60_000);

const at = "2026-01-02T01:00:00.000Z";
const step = {
  stepId: "S-01", ts: at, agent: "planner", action: "start run", result: "ok", issueKey: null, ruleId: null,
  gateVerdict: "not_run", commitSha: null, prUrl: null, tokens: null, costUsd: null, change: "Started"
};

async function world(finished: boolean, logged: boolean): Promise<string> {
  const dir = await tempFolder();
  await mkdir(path.join(dir, "state"));
  await mkdir(path.join(dir, "runs", "r"), { recursive: true });
  await writeFile(path.join(dir, "state", "current-run.json"), JSON.stringify({ runId: "r", finished }));
  if (logged) await writeFile(path.join(dir, "runs", "r", "events.jsonl"), `${JSON.stringify(step)}\n`);
  return dir;
}

describe("what a stop leaves to report", () => {
  const before = Date.parse(at) - 1000;
  const after = Date.parse(at) + 1000;

  it("reports an unfinished run, and a finished one only if it worked since the start", async () => {
    expect(await stoppedRun(await world(false, true), after)).toMatchObject({ runId: "r" });
    expect(await stoppedRun(await world(true, true), before)).toMatchObject({ runId: "r" });
    expect(await stoppedRun(await world(true, true), after)).toBeNull();
  });

  it("has nothing when no step was recorded or no run was started", async () => {
    expect(await stoppedRun(await world(false, false), before)).toBeNull();
    expect(await stoppedRun(await tempFolder(), before)).toBeNull();
  });
});
