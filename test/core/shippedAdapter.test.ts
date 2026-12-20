import path from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadAdapter } from "../../src/core/adapter.js";
import type { Adapter } from "../../src/core/adapter.js";
import { triage } from "../../src/core/triage.js";
import type { TriageDecision } from "../../src/core/triage.js";

const SHIPPED = path.join(process.cwd(), "adapters");

let repo = "";

beforeEach(async () => {
  repo = await mkdtemp(path.join(tmpdir(), "adapter-test-"));
});

afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

async function loadShipped(): Promise<Adapter> {
  await writeFile(path.join(repo, "package.json"), "{}");
  return loadAdapter(SHIPPED, repo);
}

function decide(adapter: Adapter, component: string, rule = "typescript:S1128"): TriageDecision {
  return triage({
    issue: {
      key: "K-1",
      rule,
      type: "CODE_SMELL",
      severity: "MINOR",
      tags: ["unused"],
      impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }],
      component,
      line: 1,
      message: "m"
    },
    hasCoverage: true,
    sensitivePaths: adapter.sensitivePaths,
    ruleOverrides: adapter.ruleOverrides
  });
}

describe("adapters/typescript.json", () => {
  it("runs plain npm test and reads the lcov report", async () => {
    const adapter = await loadShipped();
    expect(adapter.install).toBe("npm ci");
    expect(adapter.test).toBe("npm test");
    expect(adapter.coverage).toStrictEqual({ format: "lcov", path: "coverage/lcov.info" });
  });

  it.each([
    "auth/login.ts",
    "src/auth.ts",
    "src/Auth/session.ts",
    "src/middleware/authMiddleware.ts",
    "src/OAuthClient.ts",
    "crypto/index.ts",
    "src/utils/decryptValue.ts",
    "payments/charge.ts",
    "src/api/PaymentService.ts",
    "src/pay.ts",
    "src/billing/total.ts",
    "src/permissions/x.ts",
    "src/userPermission.ts",
    "worker/index.ts",
    "src/worker/queue.ts",
    "src/jobQueue.ts",
    "src/concurrency.ts",
    "lib/fileLock.ts",
    "src/Mutex.ts",
    "src/threads/pool.ts"
  ])("refuses sensitive file %s", async (file) => {
    const decision = decide(await loadShipped(), file);
    expect(decision.bucket).toBe("REFUSE");
    expect(decision.clause).toBe(2);
  });

  it.each(["src/app.ts", "src/routes/tasks.ts", "src/services/userService.ts", "src/store/memoryStore.ts"])(
    "leaves ordinary file %s to the other clauses",
    async (file) => {
      expect(decide(await loadShipped(), file).bucket).toBe("AUTO");
    }
  );

  it("refuses S1763 although it is tagged unused", async () => {
    expect(decide(await loadShipped(), "src/app.ts", "typescript:S1763").bucket).toBe("REFUSE");
  });
});

describe("no adapter matches", () => {
  it.each([
    ["pyproject.toml", "adapters/python.json"],
    ["pom.xml", "adapters/java.json"],
    ["go.mod", "adapters/go.json"]
  ])("for %s names %s", async (marker, needed) => {
    await writeFile(path.join(repo, marker), "");
    const load = loadAdapter(SHIPPED, repo);
    await expect(load).rejects.toThrow(needed);
    await expect(load).rejects.toThrow("Checked manifests: typescript.json");
    await expect(load).rejects.not.toThrow("adapters/typescript.json");
  });

  it("does not guess a language it cannot recognise", async () => {
    await expect(loadAdapter(SHIPPED, repo)).rejects.toThrow("adapters/<language>.json");
  });

  it("names a manifest that is not valid JSON", async () => {
    const adapters = path.join(repo, "adapters");
    await mkdir(adapters);
    await writeFile(path.join(adapters, "broken.json"), "{");
    await expect(loadAdapter(adapters, repo)).rejects.toThrow(/broken\.json/);
  });

  it("reports file errors other than not found", async () => {
    const adapters = path.join(repo, "adapters");
    await mkdir(adapters);
    const manifest = {
      language: "x", detect: ["bad\0name"], install: "i", test: "t",
      coverage: { format: "lcov", path: "c" }, sensitivePaths: [], ruleOverrides: {}
    };
    await writeFile(path.join(adapters, "x.json"), JSON.stringify(manifest));
    await expect(loadAdapter(adapters, repo)).rejects.toThrow(/null bytes/);
  });
});
