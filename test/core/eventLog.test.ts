import { describe, expect, it } from "vitest";

import path from "node:path";
import { promises as fs } from "node:fs";

import { formatStepId, type AgentEvent } from "../../src/core/events.js";
import { openEventLog } from "../../src/core/eventLog.js";

function makeEvent(step: number, overrides?: Partial<AgentEvent>): AgentEvent {
  const base: AgentEvent = {
    stepId: formatStepId(step),
    ts: new Date("2026-01-02T03:04:05.000Z").toISOString(),
    agent: "planner",
    action: "approve",
    result: "ok",
    issueKey: "ISSUE-1",
    ruleId: "rule-1",
    gateVerdict: "passed",
    commitSha: "abc123",
    prUrl: "https://example.test/pr/1",
    tokens: 10,
    costUsd: 0.1,
    change: null
  };

  return { ...base, ...overrides };
}

async function withTempDir(testFn: (dir: string) => Promise<void>): Promise<void> {
  const dir = path.join(
    process.cwd(),
    "runs",
    `night-shift-event-log-${String(Date.now())}-${Math.random().toString(16).slice(2)}`
  );
  await fs.mkdir(dir, { recursive: true });
  try {
    await testFn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function caseAppendThreeEvents(dir: string): Promise<void> {
  const log = openEventLog(dir);

  const e1 = makeEvent(1);
  const e2 = makeEvent(2);
  const e3 = makeEvent(3);

  await log.append(e1);
  await log.append(e2);
  await log.append(e3);

  const result = await log.read();
  expect(result.skippedLines).toBe(0);
  expect(result.events).toStrictEqual([e1, e2, e3]);
}

async function caseReadTruncatedJsonl(dir: string): Promise<void> {
  const file = path.join(dir, "events.jsonl");

  const e1 = makeEvent(1);
  const e2 = makeEvent(2);

  const content =
    JSON.stringify(e1) +
    "\n" +
    JSON.stringify(e2) +
    "\n" +
    '{"stepId":"S-03"';

  await fs.writeFile(file, content, "utf8");

  const log = openEventLog(dir);
  const result = await log.read();

  expect(result.skippedLines).toBe(1);
  expect(result.events).toStrictEqual([e1, e2]);
}

async function caseAppendInvalidEventNoWrite(dir: string): Promise<void> {
  const log = openEventLog(dir);
  const file = path.join(dir, "events.jsonl");

  const before = await fs.readFile(file, "utf8").catch(() => undefined);

  const invalid = makeEvent(1, { action: "patch file" });

  await expect(log.append(invalid)).rejects.toThrow();

  const after = await fs.readFile(file, "utf8").catch(() => undefined);
  expect(after).toBe(before);
}

async function caseTwoAppendsExactlyTwoLines(dir: string): Promise<void> {
  const log = openEventLog(dir);
  const file = path.join(dir, "events.jsonl");

  const e1 = makeEvent(1);
  const e2 = makeEvent(2, { agent: "worker" });

  await log.append(e1);
  await log.append(e2);

  const raw = await fs.readFile(file, "utf8");
  const lines = raw.split("\n").filter((l) => l.length > 0);

  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe(JSON.stringify(e1));
  expect(lines[1]).toBe(JSON.stringify(e2));
}

describe("eventLog", () => {
  it("append three events, then read returns them in order with skippedLines 0", async () => {
    await withTempDir(caseAppendThreeEvents);
  });

  it("read a file whose last line is truncated mid-JSON; return the complete earlier events and skippedLines 1", async () => {
    await withTempDir(caseReadTruncatedJsonl);
  });

  it("read on a missing directory returns empty and does not throw", async () => {
    const dir = path.join(
      process.cwd(),
      "runs",
      `night-shift-event-log-missing-${String(Date.now())}-${Math.random().toString(16).slice(2)}`
    );

    const log = openEventLog(dir);
    const result = await log.read();

    expect(result.skippedLines).toBe(0);
    expect(result.events).toStrictEqual([]);
  });

  it("append rejects an invalid event before writing anything; the file remains unchanged", async () => {
    await withTempDir(caseAppendInvalidEventNoWrite);
  });

  it("two appends awaited in sequence produce exactly two lines", async () => {
    await withTempDir(caseTwoAppendsExactlyTwoLines);
  });
});
