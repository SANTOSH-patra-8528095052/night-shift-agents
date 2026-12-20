import { afterEach, expect, it } from "vitest";

import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";

import type { Adapter } from "../../src/core/adapter.js";
import { loadAdapter } from "../../src/core/adapter.js";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function tempDir(name: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `${name}-`));
  tempDirs.push(dir);
  return dir;
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}


  const typescriptManifest = {
    language: "typescript",
    detect: ["package.json", "tsconfig.json"],
    install: "npm ci",
    test: "npm test -- --coverage",
    coverage: { format: "lcov", path: "coverage/lcov.info" },
    sensitivePaths: ["**/auth/**", "**/crypto/**", "**/payment*/**", "**/worker/**"],
    ruleOverrides: {
      "typescript:S5689": "REFUSE",
      "typescript:S9383": "PROPOSE",
      "typescript:S1763": "REFUSE"
    }
  } satisfies Adapter;

  it("loads a matching manifest", async () => {
    const adaptersDir = await tempDir("adapter-test-adapters-1");
    const targetRepo = await tempDir("adapter-test-repo-1");

    await writeJson(path.join(adaptersDir, "typescript.json"), typescriptManifest);
    await writeJson(path.join(targetRepo, "package.json"), { name: "x" });
    await writeJson(path.join(targetRepo, "tsconfig.json"), { compilerOptions: {} });

    const adapter = await loadAdapter(adaptersDir, targetRepo);
    expect(adapter.language).toBe("typescript");
    expect(adapter.detect).toEqual(["package.json", "tsconfig.json"]);
  });

  it("no match throws and names the needed manifest", async () => {
    const adaptersDir = await tempDir("adapter-test-adapters-2");
    const targetRepo = await tempDir("adapter-test-repo-2");

    await writeJson(path.join(targetRepo, "package.json"), { name: "x" });
    await writeJson(path.join(targetRepo, "tsconfig.json"), { compilerOptions: {} });

    await expect(loadAdapter(adaptersDir, targetRepo)).rejects.toThrow(
      "adapters/typescript.json"
    );
  });

  it("malformed adapter throws naming file and bad field", async () => {
    const adaptersDir = await tempDir("adapter-test-adapters-3");
    const targetRepo = await tempDir("adapter-test-repo-3");

    await writeJson(path.join(adaptersDir, "bad.json"), {
      language: 123
    });

    await expect(loadAdapter(adaptersDir, targetRepo)).rejects.toThrow(/bad\.json/);
    await expect(loadAdapter(adaptersDir, targetRepo)).rejects.toThrow(/language/);
  });

  it("two matching adapters throw an ambiguity error", async () => {
    const adaptersDir = await tempDir("adapter-test-adapters-4");
    const targetRepo = await tempDir("adapter-test-repo-4");

    await writeJson(path.join(adaptersDir, "a.json"), {
      language: "A",
      detect: ["package.json"],
      install: "i",
      test: "t",
      coverage: { format: "lcov", path: "coverage/lcov.info" },
      sensitivePaths: [],
      ruleOverrides: {}
    });

    await writeJson(path.join(adaptersDir, "b.json"), {
      language: "B",
      detect: ["package.json"],
      install: "i",
      test: "t",
      coverage: { format: "lcov", path: "coverage/lcov.info" },
      sensitivePaths: [],
      ruleOverrides: {}
    });

    await writeJson(path.join(targetRepo, "package.json"), { name: "x" });

    await expect(loadAdapter(adaptersDir, targetRepo)).rejects.toThrow(/Ambiguous/i);
  });
