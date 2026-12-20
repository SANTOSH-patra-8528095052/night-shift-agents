import { afterEach, beforeEach, expect, it } from "vitest";

import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";

import { openPrLedger, prBranch } from "../../src/core/prLedger.js";

const URL_1 = "https://example.test/pr/1";

let dir = "";
let file = "";

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "night-shift-pr-ledger-"));
  file = path.join(dir, "runs", "pr-ledger.json");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

it("names the branch after the issue key", () => {
  expect(prBranch("ISSUE-1")).toBe("night-shift/ISSUE-1");
});

it("starts empty when there is no file", async () => {
  const ledger = await openPrLedger(file);

  expect(ledger.get("ISSUE-1")).toBeNull();
  expect(ledger.unresolved()).toStrictEqual([]);
});

it("a reservation is on disk before reserve resolves, and a restart reports it", async () => {
  const ledger = await openPrLedger(file);
  const record = await ledger.reserve("ISSUE-1");

  const expected = { issueKey: "ISSUE-1", branch: "night-shift/ISSUE-1", prUrl: null };
  expect(record).toStrictEqual(expected);
  expect((await openPrLedger(file)).unresolved()).toStrictEqual([expected]);
});

it("a key can be reserved once, also after a restart and after its URL is known", async () => {
  const ledger = await openPrLedger(file);
  await ledger.reserve("ISSUE-1");
  await expect(ledger.reserve("ISSUE-1")).rejects.toThrow(/ISSUE-1/);
  await expect((await openPrLedger(file)).reserve("ISSUE-1")).rejects.toThrow(/ISSUE-1/);

  await ledger.recordUrl("ISSUE-1", URL_1);
  await expect((await openPrLedger(file)).reserve("ISSUE-1")).rejects.toThrow(/ISSUE-1/);
});

it("of two overlapping reservations for one key only one wins", async () => {
  const ledger = await openPrLedger(file);

  const results = await Promise.allSettled([ledger.reserve("ISSUE-1"), ledger.reserve("ISSUE-1")]);

  expect(results.map((r) => r.status)).toStrictEqual(["fulfilled", "rejected"]);
});

it("recording the URL settles the reservation and survives a restart", async () => {
  const ledger = await openPrLedger(file);
  await ledger.reserve("ISSUE-1");
  await ledger.recordUrl("ISSUE-1", URL_1);

  const reopened = await openPrLedger(file);
  expect(reopened.unresolved()).toStrictEqual([]);
  expect(reopened.get("ISSUE-1")?.prUrl).toBe(URL_1);
});

it("the same URL may be recorded again, a different one may not", async () => {
  const ledger = await openPrLedger(file);
  await ledger.reserve("ISSUE-1");
  await ledger.recordUrl("ISSUE-1", URL_1);
  await ledger.recordUrl("ISSUE-1", URL_1);

  await expect(ledger.recordUrl("ISSUE-1", "https://example.test/pr/2")).rejects.toThrow(
    /PR already exists/
  );
  expect(ledger.get("ISSUE-1")?.prUrl).toBe(URL_1);
});

it("refuses empty keys, empty URLs and URLs without a reservation", async () => {
  const ledger = await openPrLedger(file);

  await expect(ledger.reserve("")).rejects.toThrow(/issue key/);
  await expect(ledger.recordUrl("ISSUE-1", URL_1)).rejects.toThrow(/not reserved/);
  await ledger.reserve("ISSUE-1");
  await expect(ledger.recordUrl("ISSUE-1", "")).rejects.toThrow(/URL/);
});

it("overlapping writes for different keys are all kept", async () => {
  const ledger = await openPrLedger(file);
  const keys = Array.from({ length: 10 }, (_, i) => `ISSUE-${String(i)}`);

  await Promise.all(keys.map((key) => ledger.reserve(key)));

  const reopened = await openPrLedger(file);
  expect(reopened.unresolved().map((r) => r.issueKey)).toStrictEqual(keys);
});

it("a failed write leaves the key free in memory and on disk", async () => {
  const ledger = await openPrLedger(file);
  await fs.mkdir(`${file}.tmp`, { recursive: true });

  await expect(ledger.reserve("ISSUE-1")).rejects.toThrow();
  expect(ledger.get("ISSUE-1")).toBeNull();
  expect((await openPrLedger(file)).get("ISSUE-1")).toBeNull();
});

it.each([
  "not json",
  "{}",
  "[null]",
  '[{"issueKey":"A","branch":"b"}]',
  '[{"issueKey":"A","branch":"b","prUrl":null},{"issueKey":"A","branch":"b","prUrl":null}]'
])("a damaged ledger stops the run instead of reading as empty: %s", async (text) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, "utf8");

  await expect(openPrLedger(file)).rejects.toThrow();
});
