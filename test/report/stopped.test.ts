import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { onInterrupt, reportStopped, stoppedRun, type Interruptible } from "../../src/ui/stopped.js";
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

  it("says a report was written only when one was", async () => {
    const written: string[] = [];
    const write = (run: { runId: string }): Promise<void> => { written.push(run.runId); return Promise.resolve(); };
    expect(await reportStopped(await world(false, false), before, write)).toContain("there is no new report");
    expect(written).toEqual([]);
    expect(await reportStopped(await world(false, true), before, write)).toContain("Report written for run r");
    expect(written).toEqual(["r"]);
  });

  it("reports on each way of interrupting, then exits", async () => {
    const listeners = new Map<string, () => void>();
    const seen: string[] = [];
    const exited = new Promise<number>((resolve) => {
      const host: Interruptible = {
        once: (signal: NodeJS.Signals, listener: () => void): unknown => listeners.set(signal, listener),
        uptime: (): number => 5,
        exit: resolve
      };
      onInterrupt((since) => Promise.resolve(since < Date.now() ? "said" : ""), (text) => { seen.push(text); }, host);
    });
    expect([...listeners.keys()]).toEqual(["SIGINT", "SIGBREAK", "SIGHUP"]);
    listeners.get("SIGINT")?.();
    expect(await exited).toBe(130);
    expect(seen).toEqual(["said"]);
  });

  it("has nothing when no step was recorded or no run was started", async () => {
    expect(await stoppedRun(await world(false, false), before)).toBeNull();
    expect(await stoppedRun(await tempFolder(), before)).toBeNull();
  });
});
