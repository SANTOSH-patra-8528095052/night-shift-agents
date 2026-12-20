import { afterEach, describe, expect, it, vi } from "vitest";

import { parseCommand, runTests, type CommandSpec } from "../../src/worker/testRunner.js";
import { removeTempFolders, tempFolder } from "./support.js";

function script(source: string): CommandSpec {
  return { executable: process.execPath, args: ["-e", source] };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await removeTempFolders();
});

describe("runTests", () => {
  it("passes when both commands pass and hides credentials from them", async () => {
    vi.stubEnv("EXAMPLE_TOKEN", "value-to-hide");
    const result = await runTests({
      repoDir: await tempFolder(),
      install: script(""),
      test: script("console.log(String(process.env.EXAMPLE_TOKEN), process.env.CI)"),
      timeoutMs: 20_000
    });
    expect(result).toEqual({ ok: true, outputTail: "undefined 1", change: "Test command passed." });
  });

  it("returns a short redacted tail when tests fail", async () => {
    vi.stubEnv("EXAMPLE_TOKEN", "value-to-hide");
    const source = "for (let i = 0; i < 100; i++) console.log('line ' + i); console.log('value-to-' + 'hide'); process.exit(2)";
    const result = await runTests({
      repoDir: await tempFolder(), install: null, test: script(source), timeoutMs: 20_000
    });
    expect(result).toMatchObject({ ok: false, phase: "test", reason: "command_failed", exitCode: 2 });
    expect(result.outputTail.split("\n")).toHaveLength(20);
    expect(result.outputTail).toMatch(/line 99\n\[redacted\]$/);
  });

  it("does not run tests when install fails", async () => {
    const result = await runTests({
      repoDir: await tempFolder(),
      install: script("process.exit(1)"),
      test: script("console.log('ran')"),
      timeoutMs: 20_000
    });
    expect(result).toMatchObject({ ok: false, phase: "install", exitCode: 1, outputTail: "" });
  });

  it("reports timeouts and programs that cannot start", async () => {
    const repoDir = await tempFolder();
    const slow = await runTests({
      repoDir, install: null, test: script("setInterval(() => {}, 1000)"), timeoutMs: 1000
    });
    expect(slow).toMatchObject({ reason: "timed_out", change: "Test command timed out." });
    const missing = await runTests({
      repoDir, install: null, test: { executable: "no-such-program-here", args: [] }, timeoutMs: 1000
    });
    expect(missing).toMatchObject({ reason: "could_not_start" });
  }, 20_000);
});

describe("parseCommand", () => {
  it("splits plain commands and refuses shell syntax", () => {
    expect(parseCommand("npm test -- --run")).toEqual({ executable: "npm", args: ["test", "--", "--run"] });
    for (const command of ["", " ", "npm ci && npm test", "a | b", "echo $X", "a\nb", "echo 'x'"]) {
      expect(parseCommand(command)).toBeNull();
    }
  });
});
