import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { redactSecrets, runCommand, withoutSecrets } from "../../src/worker/process.js";
import { normalizeRepoPath, oneLine, shortPath } from "../../src/worker/values.js";
import { removeTempFolders, tempFolder, writeFiles } from "./support.js";

const node = process.execPath;

afterEach(removeTempFolders);

describe("runCommand", () => {
  it("passes shell characters through as plain arguments", async () => {
    const args = ["a b", "$(whoami)", "& calc", "%PATH%", "\"quoted\"", ";ls", "`x`"];
    const script = "process.stdout.write(JSON.stringify(process.argv.slice(1)))";
    const result = await runCommand({
      executable: node, args: ["-e", script, "--", ...args], cwd: process.cwd(), timeoutMs: 20_000
    });
    expect(result.status).toBe("ok");
    expect(JSON.parse(result.stdout)).toEqual(args);
  });

  it("sends input and reports a non-zero exit", async () => {
    const script = "process.stdin.on('data', d => process.stderr.write(d)).on('end', () => process.exit(3))";
    const result = await runCommand({
      executable: node, args: ["-e", script], cwd: process.cwd(), timeoutMs: 20_000, input: "hello"
    });
    expect(result).toMatchObject({ status: "non_zero", exitCode: 3, stderr: "hello" });
  });

  it("keeps only the end of long output", async () => {
    const script = "process.stdout.write('x'.repeat(5000) + 'END')";
    const result = await runCommand({
      executable: node, args: ["-e", script], cwd: process.cwd(), timeoutMs: 20_000, maxOutputBytes: 10
    });
    expect(result).toMatchObject({ stdout: "xxxxxxxEND", truncated: true });
  });

  it("stops the whole process tree on timeout", async () => {
    const folder = await tempFolder();
    await writeFiles(folder, {
      "child.mjs": "import fs from 'node:fs'; fs.writeFileSync('started', ''); setTimeout(() => fs.writeFileSync('survived', ''), 6000);",
      "parent.mjs": "import { spawn } from 'node:child_process'; spawn(process.execPath, ['child.mjs'], { stdio: 'inherit' }); setInterval(() => {}, 1000);"
    });
    const result = await runCommand({ executable: node, args: ["parent.mjs"], cwd: folder, timeoutMs: 3000 });
    expect(result).toMatchObject({ status: "timed_out", exitCode: null });
    expect(existsSync(path.join(folder, "started"))).toBe(true);
    await delay(5000);
    expect(existsSync(path.join(folder, "survived"))).toBe(false);
  }, 30_000);

});

describe("program lookup", () => {
  it("runs npm", async () => {
    const result = await runCommand({
      executable: "npm", args: ["--version"], cwd: process.cwd(), timeoutMs: 60_000
    });
    expect(result.status).toBe("ok");
    expect(result.stdout).toMatch(/^\d+\.\d+/);
  }, 60_000);

  it("never starts a program found only in the working folder", async () => {
    const folder = await tempFolder();
    await writeFiles(folder, { "planted-tool": "", "planted-tool.exe": "" });
    for (const executable of ["planted-tool", "./planted-tool"]) {
      const result = await runCommand({ executable, args: [], cwd: folder, timeoutMs: 5000 });
      expect(result.status).toBe("spawn_failed");
    }
  });

  it("reports programs that cannot start and bad timeouts", async () => {
    const missing = path.join(await tempFolder(), "missing.exe");
    const request = { executable: missing, args: [], cwd: process.cwd() };
    expect((await runCommand({ ...request, timeoutMs: 5000 })).status).toBe("spawn_failed");
    expect((await runCommand({ ...request, executable: node, timeoutMs: 0 })).status).toBe("spawn_failed");
  });
});

describe("secrets", () => {
  it("removes credential variables and masks their values", () => {
    const env = { SONAR_TOKEN: "value-to-hide", PATH: "/bin" };
    expect(withoutSecrets(env)).toEqual({ PATH: "/bin" });
    expect(withoutSecrets({ PATH: "/bin", DISCORD_WEBHOOK_URL: "https://d.test/h" })).toEqual({ PATH: "/bin" });
    const url = ["https://user", "pw@example.test/x"].join(":");
    expect(redactSecrets(`got value-to-hide from ${url}`, env)).toBe(
      "got [redacted] from https://[redacted]@example.test/x"
    );
  });
});

describe("text and path helpers", () => {
  it("produces one short line", () => {
    expect(oneLine("a\r\n\tb\u2028c")).toBe("a b c");
    expect(oneLine("x".repeat(500))).toHaveLength(200);
    expect(shortPath(`src/${"d/".repeat(100)}file.ts`)).toMatch(/^\.\.\..*file\.ts$/);
  });

  it("rejects paths that leave the repository", () => {
    expect(normalizeRepoPath(String.raw`src\a.ts`)).toBe("src/a.ts");
    for (const unsafe of ["", "../a", "/etc/x", "C:/x", "a/../b", ".git/config", "a//b", "a\nb"]) {
      expect(normalizeRepoPath(unsafe)).toBeNull();
    }
  });
});
