import { describe, expect, it } from "vitest";

import { formatStepId, validateEvent } from "../../src/core/events.js";

const baseEvent = {
  stepId: "S-01",
  ts: new Date().toISOString(),
  agent: "planner" as const,
  action: "approve",
  result: "ok" as const,
  issueKey: "ISSUE-1",
  ruleId: "rule-1",
  gateVerdict: "passed" as const,
  commitSha: "abc123",
  prUrl: "https://example.test/pr/1",
  tokens: 10,
  costUsd: 0.1,
  change: null
};

describe("formatStepId", () => {
  it("pads 1 and 12, does not pad 123, and throws on 0 and -1", () => {
    expect(formatStepId(1)).toBe("S-01");
    expect(formatStepId(12)).toBe("S-12");
    expect(formatStepId(123)).toBe("S-123");

    expect(() => formatStepId(0)).toThrow(RangeError);
    expect(() => formatStepId(-1)).toThrow(RangeError);
  });
});

describe("validateEvent basics", () => {
  it("a valid event round-trips through validateEvent unchanged", () => {
    expect(validateEvent(baseEvent)).toBe(baseEvent);
  });

  it("a missing field is rejected and the message names that field", () => {
    const { stepId: _stepId, ...eventWithoutStepId } = baseEvent;
    expect(_stepId).toBe("S-01");

    expect(() => validateEvent(eventWithoutStepId)).toThrowError(/stepId/);
  });

  it("a wrong-typed field (tokens as a string) is rejected", () => {
    const event = { ...baseEvent, tokens: "10" };
    expect(() => validateEvent(event)).toThrowError(/tokens/);
  });

  it("result 'ok' with action 'patch file' and change null is rejected", () => {
    const event = { ...baseEvent, action: "patch file", result: "ok", change: null };
    expect(() => validateEvent(event)).toThrowError(/change description/i);
  });
});

describe("validateEvent refused rule", () => {
  it("result 'refused' with change null is accepted", () => {
    const event = {
      ...baseEvent,
      action: "patch file",
      result: "refused" as const,
      gateVerdict: "not_run" as const,
      commitSha: null,
      prUrl: null,
      tokens: null,
      costUsd: null,
      change: null
    };

    expect(validateEvent(event)).toBe(event);
  });
});

describe("validateEvent change string rules", () => {
  it("change of 201 characters is rejected", () => {
    const tooLongChange = "a".repeat(201);
    const event = {
      ...baseEvent,
      agent: "worker" as const,
      action: "check",
      issueKey: null,
      ruleId: null,
      gateVerdict: "passed" as const,
      commitSha: null,
      prUrl: null,
      tokens: null,
      costUsd: null,
      change: tooLongChange
    };

    expect(() => validateEvent(event)).toThrowError(/change/);
  });

  it("change containing a newline is rejected", () => {
    const newlineChange = "a\nb";
    const event = {
      ...baseEvent,
      agent: "worker" as const,
      action: "check",
      issueKey: null,
      ruleId: null,
      gateVerdict: "passed" as const,
      commitSha: null,
      prUrl: null,
      tokens: null,
      costUsd: null,
      change: newlineChange
    };

    expect(() => validateEvent(event)).toThrowError(/change/);
  });
});
