import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { estimateCostUsd, estimateFileTokens, modelFor, openBudget, type ModeConfig, type Modes } from "../../src/core/budget.js";
import { removeTempFolders, tempFolder, writeFiles } from "../worker/support.js";

afterEach(removeTempFolders, 60_000);

const mode = (capUsd: number): ModeConfig => ({
  capUsd, strikes: 2, propose: true, models: { AUTO: "small", PROPOSE: "big" }, maxFileTokens: 1000
});
const modes: Modes = { thrifty: mode(2), balanced: mode(5), overdrive: mode(10) };

async function file(): Promise<string> {
  return path.join(await tempFolder(), "budget.json");
}

describe("estimates", () => {
  it("prices a job from its model and file size", () => {
    expect(estimateFileTokens("a".repeat(400))).toBe(100);
    expect(estimateCostUsd({ baseUsd: 0.1, perThousandFileTokensUsd: 0.2 }, 2000)).toBeCloseTo(0.5);
    expect(modelFor(mode(1), "AUTO")).toBe("small");
    expect(modelFor(mode(1), "PROPOSE")).toBe("big");
  });
});

describe("the wallet: spending", () => {
  it("refuses a job over the remaining money and charges the real cost", async () => {
    const budget = await openBudget(await file(), "thrifty", modes);

    expect(await budget.reserve("A", 2.5)).toBe(false);
    expect(await budget.reserve("A", 1.5)).toBe(true);
    expect(budget.remainingUsd()).toBeCloseTo(0.5);
    await budget.settle("A", 0.4);
    expect(budget.state().spentUsd).toBeCloseTo(0.4);
    expect(budget.remainingUsd()).toBeCloseTo(1.6);
  });

  it("keeps the estimate when the cost is unknown and ignores a stranger's settle", async () => {
    const budget = await openBudget(await file(), "balanced", modes);

    await budget.reserve("A", 1);
    await budget.settle("B", 9);
    await budget.settle("A", null);
    expect(budget.state().spentUsd).toBe(1);
  });

});

describe("the wallet: a chosen mode", () => {
  it("moves a saved wallet to it without giving money back", async () => {
    const saved = await file();
    const first = await openBudget(saved, "thrifty", modes);
    await first.reserve("A", 1.5);

    expect((await openBudget(saved, "balanced", modes)).state()).toMatchObject({ mode: "thrifty", capUsd: 2 });
    const chosen = await openBudget(saved, "balanced", modes, true);
    expect(chosen.switchedFrom).toBe("thrifty");
    expect(chosen.state()).toMatchObject({ startMode: "balanced", mode: "balanced", capUsd: 5, spentUsd: 1.5 });
    expect((await openBudget(saved, "balanced", modes, true)).switchedFrom).toBeNull();
  });
});

describe("the wallet: modes and restarts", () => {
  it("drops one mode, once, at 80% and keeps the original wallet", async () => {
    const budget = await openBudget(await file(), "overdrive", modes);
    await budget.reserve("A", 7.9);
    await budget.settle("A", null);
    expect(await budget.downshiftIfNeeded()).toBeNull();

    await budget.reserve("B", 0.2);
    await budget.settle("B", null);
    expect(await budget.downshiftIfNeeded()).toBe("balanced");
    expect(await budget.downshiftIfNeeded()).toBeNull();
    expect(budget.state()).toMatchObject({ startMode: "overdrive", mode: "balanced", capUsd: 10 });
  });

  it("never drops below thrifty", async () => {
    const budget = await openBudget(await file(), "thrifty", modes);
    await budget.reserve("A", 1.9);
    await budget.settle("A", null);

    expect(await budget.downshiftIfNeeded()).toBeNull();
  });

  it("resumes with the saved mode and money, counting a lost reservation as spent", async () => {
    const saved = await file();
    const first = await openBudget(saved, "balanced", modes);
    await first.reserve("A", 1);
    await first.settle("A", 1);
    await first.reserve("B", 0.5);

    const second = await openBudget(saved, "overdrive", modes);
    expect(second.state()).toMatchObject({ mode: "balanced", capUsd: 5, spentUsd: 1.5, pending: null });
    expect(JSON.parse(await readFile(saved, "utf8"))).toMatchObject({ spentUsd: 1.5 });
  });

  it("refuses a damaged checkpoint instead of starting a fresh wallet", async () => {
    const folder = await tempFolder();
    for (const bad of ['{"mode":"fast"}', "[]", '{"startMode":"balanced","mode":"balanced","capUsd":5,"spentUsd":1,"pending":{"issueKey":1}}']) {
      await writeFiles(folder, { "budget.json": bad });
      await expect(openBudget(path.join(folder, "budget.json"), "balanced", modes)).rejects.toThrow(/Invalid budget/);
    }
  });
});
