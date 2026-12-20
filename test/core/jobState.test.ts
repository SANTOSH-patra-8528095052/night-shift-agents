import { expect, it } from "vitest";

import {
  isInFlight,
  isTerminal,
  stateAfterFailure,
  transition,
  type Job,
  type JobState,
  type StrikeLimit,
  type TransitionOptions
} from "../../src/core/jobState.js";

const PR_URL = "https://example.test/pr/1";

function makeJob(state: JobState, attempts: number, overrides?: Partial<Job>): Job {
  return Object.freeze({
    issueKey: "ISSUE-1",
    ruleId: "rule-1",
    bucket: "AUTO",
    filePath: "src/index.ts",
    state,
    attempts,
    lastFailureReason: null,
    branch: null,
    commitSha: null,
    prUrl: null,
    costUsd: 0.1,
    ...overrides
  });
}

/** In-flight states before the PR is ready for review: the only ones that can fail. */
const working: readonly JobState[] = [
  "claimed",
  "patched",
  "tests_passed",
  "gate_pending",
  "gate_passed"
];
const forward: readonly JobState[] = ["queued", ...working, "pr_opened", "verified", "done"];
const final: readonly JobState[] = ["done", "quarantined"];
const all: readonly JobState[] = [...forward, "quarantined", "deferred"];

function moved(job: Job, to: JobState, options?: TransitionOptions): Job {
  const result = transition(job, to, options);
  if (!result.ok) {
    throw new Error(result.reason);
  }
  return result.job;
}

function refusal(job: Job, to: JobState, options?: TransitionOptions): string {
  const result = transition(job, to, options);
  if (result.ok) {
    throw new Error(`expected ${job.state} -> ${to} to be refused`);
  }
  return result.reason;
}

it("isTerminal and isInFlight split the states", () => {
  expect(all.filter((s) => isTerminal(s))).toStrictEqual(["done", "quarantined", "deferred"]);
  expect(all.filter((s) => isInFlight(s))).toStrictEqual([...working, "verified"]);
});

it("allows exactly the transitions in the table", () => {
  const table: Readonly<Record<JobState, readonly JobState[]>> = {
    queued: ["claimed", "quarantined", "deferred"],
    claimed: ["queued", "patched", "quarantined", "deferred"],
    patched: ["queued", "tests_passed", "quarantined", "deferred"],
    tests_passed: ["queued", "gate_pending", "quarantined", "deferred"],
    gate_pending: ["queued", "gate_passed", "quarantined", "deferred"],
    gate_passed: ["queued", "pr_opened", "quarantined", "deferred"],
    pr_opened: ["verified"],
    verified: ["done"],
    done: [],
    quarantined: [],
    deferred: ["queued"]
  };

  for (const from of all) {
    // No strikes allows a requeue, two strikes a quarantine.
    const reachable = all.filter((to) =>
      [0, 2].some(
        (n) => transition(makeJob(from, n, { prUrl: PR_URL }), to, { failureReason: "x" }).ok
      )
    );
    expect([from, reachable]).toStrictEqual([from, table[from]]);
  }
});

it("each legal forward transition succeeds and leaves the input alone", () => {
  for (const [i, from] of forward.slice(0, -1).entries()) {
    const to = forward[i + 1] ?? from;
    const job = makeJob(from, 0, { prUrl: PR_URL });
    const next = moved(job, to);

    expect(next).toStrictEqual({ ...job, state: to });
    expect(Object.isFrozen(next)).toBe(true);
    expect(job.state).toBe(from);
  }
});

it("pr_opened, verified and done are refused without a PR URL", () => {
  expect(refusal(makeJob("gate_passed", 0), "pr_opened")).toContain("prUrl");
  expect(refusal(makeJob("pr_opened", 0), "verified")).toContain("prUrl");
  expect(refusal(makeJob("verified", 0), "done")).toContain("prUrl");
});

it("a job whose PR is ready is never deferred, requeued or quarantined", () => {
  for (const from of ["pr_opened", "verified"] as const) {
    for (const to of ["deferred", "queued", "quarantined"] as const) {
      for (const attempts of [0, 1, 3]) {
        const job = makeJob(from, attempts, { prUrl: PR_URL });
        expect(refusal(job, to, { failureReason: "x" })).toContain(`${from} -> ${to}`);
      }
    }
  }
});

it("deferred is reachable from queued and every working state, without a strike", () => {
  for (const from of ["queued", ...working] as const) {
    expect(moved(makeJob(from, 1), "deferred")).toMatchObject({ state: "deferred", attempts: 1 });
  }
});

it("deferred returns to queued without a strike, and goes nowhere else", () => {
  expect(moved(makeJob("deferred", 1), "queued")).toMatchObject({ state: "queued", attempts: 1 });

  for (const to of all.filter((s) => s !== "queued")) {
    expect(refusal(makeJob("deferred", 5), to, { failureReason: "x" })).toContain(
      `deferred -> ${to}`
    );
  }
});

it("a failed in-flight job returns to queued with one more attempt and the reason", () => {
  for (const from of working) {
    const next = moved(makeJob(from, 0), "queued", { failureReason: "tests failed" });
    expect(next).toMatchObject({
      state: "queued",
      attempts: 1,
      lastFailureReason: "tests failed"
    });
  }
});

it("a failure without a fresh reason is refused", () => {
  const job = makeJob("patched", 0, { lastFailureReason: "an older failure" });
  for (const options of [{}, { failureReason: null }, { failureReason: "  " }]) {
    expect(refusal(job, "queued", options)).toContain("failure reason");
    expect(refusal({ ...job, attempts: 1 }, "quarantined", options)).toContain("failure reason");
  }
});

it.each<[StrikeLimit | undefined, number]>([
  [undefined, 2],
  [1, 1],
  [2, 2],
  [3, 3]
])("strike limit %s quarantines on failure number %i", (strikeLimit, failures) => {
  const options: TransitionOptions = {
    failureReason: "gate failed",
    ...(strikeLimit === undefined ? {} : { strikeLimit })
  };

  for (let attempts = 0; attempts < failures - 1; attempts++) {
    const job = makeJob("gate_pending", attempts);
    expect(stateAfterFailure(job, strikeLimit)).toBe("queued");
    expect(moved(job, "queued", options).attempts).toBe(attempts + 1);
    expect(refusal(job, "quarantined", options)).toContain("strike limit");
  }

  const last = makeJob("gate_pending", failures - 1);
  expect(stateAfterFailure(last, strikeLimit)).toBe("quarantined");
  expect(refusal(last, "queued", options)).toContain("strike limit");
  expect(moved(last, "quarantined", options)).toMatchObject({
    state: "quarantined",
    attempts: failures,
    lastFailureReason: "gate failed"
  });
});

it("a queued job is quarantined only on strikes it already has", () => {
  const struck = makeJob("queued", 1, { lastFailureReason: "tests failed" });

  expect(refusal(struck, "quarantined")).toContain("strike limit");
  expect(moved(struck, "quarantined", { strikeLimit: 1 })).toMatchObject({
    state: "quarantined",
    attempts: 1,
    lastFailureReason: "tests failed"
  });
});

it("nothing leaves done or quarantined", () => {
  for (const from of final) {
    for (const to of all) {
      const reason = refusal(makeJob(from, 9, { prUrl: PR_URL }), to, { failureReason: "x" });
      expect(reason).toContain(`${from} -> ${to}`);
    }
  }
});

it("skipping or reversing a step is refused and names both states", () => {
  const illegal: ReadonlyArray<readonly [JobState, JobState]> = [
    ["queued", "queued"],
    ["queued", "patched"],
    ["queued", "done"],
    ["patched", "gate_pending"],
    ["gate_pending", "verified"],
    ["gate_passed", "verified"],
    ["pr_opened", "done"],
    ["pr_opened", "gate_pending"],
    ["verified", "pr_opened"]
  ];

  for (const [from, to] of illegal) {
    const reason = refusal(makeJob(from, 0, { prUrl: PR_URL }), to, { failureReason: "x" });
    expect(reason).toContain(`${from} -> ${to}`);
  }
});
