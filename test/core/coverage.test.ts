import path from "node:path";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadCoverage, parseLcov } from "../../src/core/coverage.js";

const WINDOWS_REPORT = [
  "TN:",
  String.raw`SF:C:\work\repo\src\app.ts`,
  "DA:1,0",
  "DA:2,4",
  "end_of_record",
  String.raw`SF:C:\work\repo\src\dead.ts`,
  "DA:1,0",
  "end_of_record"
].join("\r\n");

describe("parseLcov", () => {
  it("matches absolute Windows paths whatever the drive or name case", () => {
    const report = parseLcov(WINDOWS_REPORT, String.raw`c:\Work\repo`);
    expect(report.hasCoverage("src/app.ts")).toBe(true);
    expect(report.hasCoverage(String.raw`src\app.ts`)).toBe(true);
  });

  it("says no when every line has zero hits", () => {
    const report = parseLcov(WINDOWS_REPORT, "C:/work/repo/");
    expect(report.hasCoverage("src/dead.ts")).toBe(false);
  });

  it("matches absolute Linux paths and keeps their case", () => {
    const report = parseLcov("SF:/home/ci/repo/src/App.ts\nDA:1,1\nend_of_record\n", "/home/ci/repo");
    expect(report.hasCoverage("src/App.ts")).toBe(true);
    expect(report.hasCoverage("src/app.ts")).toBe(false);
  });

  it.each(["src/app.ts", "./src/app.ts"])("matches the relative path %s", (file) => {
    expect(parseLcov(`SF:${file}\nDA:1,1\n`, "/repo").hasCoverage("src/app.ts")).toBe(true);
  });

  it("starts a new file at each SF line even without end_of_record", () => {
    const report = parseLcov("SF:a.ts\nDA:1,0\nSF:b.ts\nDA:1,1\n", "/repo");
    expect(report.hasCoverage("a.ts")).toBe(false);
    expect(report.hasCoverage("b.ts")).toBe(true);
  });

  it.each([
    ["a file outside the repo", "SF:/other/src/app.ts\nDA:1,1\n"],
    ["a sibling folder with the same prefix", "SF:/repo-old/src/app.ts\nDA:1,1\n"],
    ["the same name in another package", "SF:/repo/packages/a/src/app.ts\nDA:1,1\n"],
    ["a malformed hit count", "SF:/repo/src/app.ts\nDA:1,many\n"],
    ["a line count with no hits listed", "SF:/repo/src/app.ts\nLF:9\n"],
    ["hits before any file", "DA:1,1\nSF:/repo/src/app.ts\n"],
    ["hits after the record ended", "SF:/repo/src/app.ts\nend_of_record\nDA:1,1\n"],
    ["an empty report", ""]
  ])("says no for %s", (_name, text) => {
    expect(parseLcov(text, "/repo").hasCoverage("src/app.ts")).toBe(false);
  });

  it("says no for an empty path or one that leaves the repo", () => {
    const report = parseLcov("SF:/repo/a.ts\nDA:1,1\n", "/repo");
    expect(report.hasCoverage("")).toBe(false);
    expect(report.hasCoverage("../repo/a.ts")).toBe(false);
  });
});

describe("loadCoverage", () => {
  const lcov = { format: "lcov", path: "coverage/lcov.info" };
  let repo = "";

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), "coverage-test-"));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("reads the report the adapter names", async () => {
    await mkdir(path.join(repo, "coverage"));
    const source = path.join(repo, "src", "app.ts");
    await writeFile(path.join(repo, "coverage", "lcov.info"), `SF:${source}\nDA:1,2\n`);
    expect((await loadCoverage(repo, lcov)).hasCoverage("src/app.ts")).toBe(true);
  });

  it("treats a missing report as no coverage", async () => {
    expect((await loadCoverage(repo, lcov)).hasCoverage("src/app.ts")).toBe(false);
  });

  it("rejects a format it cannot read", async () => {
    await expect(loadCoverage(repo, { ...lcov, format: "cobertura" })).rejects.toThrow(/cobertura/);
  });
});
