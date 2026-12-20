import { afterEach, beforeEach, expect, it } from "vitest";

import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";

import { formatStepId, type AgentEvent } from "../../src/core/events.js";
import { openEventLog } from "../../src/core/eventLog.js";

let dir = "";
let file = "";

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "night-shift-event-log-"));
  file = path.join(dir, "events.jsonl");
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function makeEvent(step: number, overrides?: Partial<AgentEvent>): AgentEvent {
  const base: AgentEvent = {
    stepId: formatStepId(step),
    ts: "2026-01-02T03:04:05.000Z",
    agent: "planner",
    action: "approve",
    result: "ok",
    issueKey: "ISSUE-1",
    ruleId: "rule-1",
    gateVerdict: "passed",
    commitSha: null,
    prUrl: null,
    tokens: 10,
    costUsd: 0.1,
    change: null
  };

  return { ...base, ...overrides };
}

function toLine(event: AgentEvent): string {
  return JSON.stringify(event) + "\n";
}

it("append three events, then read returns them in order with skippedLines 0", async () => {
  const log = openEventLog(dir);
  const events = [makeEvent(1), makeEvent(2), makeEvent(3)];
  for (const event of events) {
    await log.append(event);
  }

  expect(await log.read()).toStrictEqual({ events, skippedLines: 0 });
});

it("a truncated last line is skipped and the complete earlier events are kept", async () => {
  const complete = [makeEvent(1), makeEvent(2)];
  await fs.writeFile(file, complete.map(toLine).join("") + '{"stepId":"S-03"', "utf8");

  expect(await openEventLog(dir).read()).toStrictEqual({ events: complete, skippedLines: 1 });
});

it("appends after a torn last line are not lost", async () => {
  await fs.writeFile(file, toLine(makeEvent(1)) + '{"stepId":"S-02","ts"', "utf8");

  const log = openEventLog(dir);
  await log.append(makeEvent(3));
  await log.append(makeEvent(4));

  const result = await log.read();
  expect(result.events.map((e) => e.stepId)).toStrictEqual(["S-01", "S-03", "S-04"]);
  expect(result.skippedLines).toBe(1);
});

it("a complete last line that only lacks its newline is kept", async () => {
  await fs.writeFile(file, JSON.stringify(makeEvent(1)), "utf8");

  const log = openEventLog(dir);
  await log.append(makeEvent(2));

  expect(await log.read()).toStrictEqual({
    events: [makeEvent(1), makeEvent(2)],
    skippedLines: 0
  });
});

it("nextStepId starts at S-01 and never hands out the same id twice", async () => {
  const log = openEventLog(dir);

  const ids = await Promise.all([log.nextStepId(), log.nextStepId(), log.nextStepId()]);

  expect(ids).toStrictEqual(["S-01", "S-02", "S-03"]);
});

it("nextStepId continues after a restart", async () => {
  const first = openEventLog(dir);
  await first.append(makeEvent(9));
  await first.append(makeEvent(10));

  expect(await openEventLog(dir).nextStepId()).toBe("S-11");
});

it("nextStepId does not reuse the id on a torn line", async () => {
  await fs.writeFile(file, toLine(makeEvent(1)) + '{"stepId":"S-02","ts"', "utf8");

  expect(await openEventLog(dir).nextStepId()).toBe("S-03");
});

it("append rejects a step id that is already in the log, also after a restart", async () => {
  await openEventLog(dir).append(makeEvent(1));
  const before = await fs.readFile(file, "utf8");

  await expect(openEventLog(dir).append(makeEvent(1))).rejects.toThrow(/S-01/);
  expect(await fs.readFile(file, "utf8")).toBe(before);
});

it("overlapping appends each land on their own line, in call order", async () => {
  const log = openEventLog(dir);
  const events = Array.from({ length: 20 }, (_, i) => makeEvent(i + 1));

  await Promise.all(events.map((event) => log.append(event)));

  expect(await log.read()).toStrictEqual({ events, skippedLines: 0 });
});

it("read on a missing directory returns empty and does not throw", async () => {
  const log = openEventLog(path.join(dir, "missing"));

  expect(await log.read()).toStrictEqual({ events: [], skippedLines: 0 });
});

it("append rejects an invalid event before writing anything", async () => {
  const log = openEventLog(dir);

  await expect(log.append(makeEvent(1, { action: "patch file" }))).rejects.toThrow(/change/);
  expect(await fs.readdir(dir)).toStrictEqual([]);
});

it("two appends produce exactly two lines", async () => {
  const log = openEventLog(dir);
  await log.append(makeEvent(1));
  await log.append(makeEvent(2, { agent: "worker" }));

  expect(await fs.readFile(file, "utf8")).toBe(
    toLine(makeEvent(1)) + toLine(makeEvent(2, { agent: "worker" }))
  );
});
