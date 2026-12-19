import { expect, it } from "vitest";

import {
  isTerminal,
  transition,
  type Bucket,
  type Job,
  type JobState
} from "../../src/core/jobState.js";

function makeJob(state: JobState, attempts: number): Job {
  const job: Job = {
    issueKey: "ISSUE-1",
    ruleId: "rule-1",
    bucket: "AUTO" satisfies Bucket,
    filePath: "src/index.ts",
    state,
    attempts,
    lastFailureReason: null,
    branch: null,
    commitSha: null,
    prUrl: null,
    costUsd: 0.1
  };

  return Object.freeze(job);
}

const nonTerminal: JobState[] = [
  "queued",
  "claimed",
  "patched",
  "tests_passed",
  "gate_pending",
  "gate_passed",
  "verified",
  "pr_opened"
];

const terminal: JobState[] = ["done", "quarantined", "deferred"];

function expectOk(from: JobState, to: JobState, attempts: number): void {
  const job = makeJob(from, attempts);
  const result = transition(job, to);

  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.job).not.toBe(job);
    expect(result.job.state).toBe(to);
    expect(Object.isFrozen(result.job)).toBe(true);
  }

  expect(job.state).toBe(from);
}

function expectIllegal(from: JobState, to: JobState, attempts: number): void {
  const job = makeJob(from, attempts);
  const result = transition(job, to);

  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.reason).toContain(from);
    expect(result.reason).toContain(to);
  }

  expect(job.state).toBe(from);
}

it("isTerminal identifies terminal states", () => {
  for (const s of nonTerminal) {
    expect(isTerminal(s)).toBe(false);
  }
  for (const s of terminal) {
    expect(isTerminal(s)).toBe(true);
  }
});

it("each of the eight legal forward transitions succeeds", () => {
  const forwardPairs: Array<readonly [JobState, JobState]> = [
    ["queued", "claimed"],
    ["claimed", "patched"],
    ["patched", "tests_passed"],
    ["tests_passed", "gate_pending"],
    ["gate_pending", "gate_passed"],
    ["gate_passed", "verified"],
    ["verified", "pr_opened"],
    ["pr_opened", "done"]
  ];

  for (const [from, to] of forwardPairs) {
    expectOk(from, to, 0);
  }
});

it("deferred is reachable from every non-terminal state", () => {
  for (const from of nonTerminal) {
    expectOk(from, "deferred", 0);
  }
});

it("quarantined is rejected at attempts 0 and 1, and accepted at 2", () => {
  for (const from of nonTerminal) {
    for (const attempts of [0, 1]) {
      const job = makeJob(from, attempts);
      const result = transition(job, "quarantined");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain(from);
        expect(result.reason).toContain("quarantined");
        expect(result.reason.toLowerCase()).toContain("two");
      }

      expect(job.state).toBe(from);
    }

    expectOk(from, "quarantined", 2);
  }
});

it("no transition out of done, quarantined, or deferred", () => {
  const toValues: JobState[] = [
    "queued",
    "claimed",
    "patched",
    "tests_passed",
    "gate_pending",
    "gate_passed",
    "verified",
    "pr_opened",
    "done",
    "quarantined",
    "deferred"
  ];

  for (const from of terminal) {
    for (const to of toValues) {
      expectIllegal(from, to, 999);
    }
  }
});

it("a table-driven set of illegal pairs is rejected (with both state names in the reason)", () => {
  const illegal: Array<{ from: JobState; to: JobState; attempts: number }> = [
    { from: "queued", to: "gate_passed", attempts: 0 },
    { from: "queued", to: "patched", attempts: 0 },
    { from: "claimed", to: "queued", attempts: 0 },
    { from: "patched", to: "gate_pending", attempts: 0 },
    { from: "tests_passed", to: "verified", attempts: 0 },
    { from: "gate_pending", to: "verified", attempts: 0 },
    { from: "gate_passed", to: "pr_opened", attempts: 0 },
    { from: "verified", to: "done", attempts: 0 },
    { from: "pr_opened", to: "gate_pending", attempts: 0 },
    { from: "queued", to: "done", attempts: 0 },
    { from: "queued", to: "quarantined", attempts: 1 }
  ];

  for (const pair of illegal) {
    expectIllegal(pair.from, pair.to, pair.attempts);
  }
});
