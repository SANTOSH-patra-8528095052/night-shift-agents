import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { countAtStart, createEstimator } from "../../src/agents/estimate.js";
import { openPrLedger } from "../../src/core/prLedger.js";
import type { TestRequest, TestRunResult } from "../../src/worker/testRunner.js";
import { removeTempFolders, tempFolder } from "../worker/support.js";
import { createWorld, projectDir } from "./world.js";

afterEach(removeTempFolders, 60_000);

describe("the estimate for tonight", { timeout: 120_000 }, () => {
  it("measures coverage by running the tests, once, and leaves out issues that have a PR", async () => {
    const root = await tempFolder();
    const world = await createWorld(root);
    let runs = 0;
    let broken = true;
    const services = {
      ...world.services,
      runTests: async (request: TestRequest): Promise<TestRunResult> => {
        runs += 1;
        if (broken) return { ok: false, phase: "test", reason: "command_failed", exitCode: 1, outputTail: "", change: "Tests failed." };
        return world.services.runTests(request);
      }
    };
    let prepared = 0;
    const prepare = (): Promise<void> => { prepared += 1; return Promise.resolve(); };
    const estimate = createEstimator({ ...world, services, adaptersDir: path.join(projectDir, "adapters"), prepare });
    const said: string[] = [];
    const say = (text: string): void => { said.push(text); };

    await countAtStart(estimate, say);
    expect(said.at(-1)).toContain("Could not count the issues");
    expect(said.at(-1)).toContain("tests fail");
    broken = false;
    await countAtStart(estimate, say);
    expect(said.at(-1)).toBe("3 open issues in SonarQube now, 2 safe to fix.");
    const first = await estimate();
    expect(first.note).toBe("3 open issues in SonarQube now, 2 safe to fix.");
    expect(first.jobs.map((job) => job.bucket)).toEqual(["AUTO", "AUTO"]);

    const ledger = await openPrLedger(path.join(root, "state", "pr-ledger.json"));
    await ledger.reserve("ISSUE-alpha");
    expect((await estimate()).jobs).toHaveLength(1);
    expect(runs).toBe(2);
    expect(prepared).toBe(4);
  });
});
