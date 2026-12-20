import { describe, expect, it } from "vitest";

import { CODE_CHANGING_ACTIONS, formatStepId, validateEvent } from "../../src/core/events.js";

const baseEvent = {
  stepId: "S-01",
  ts: new Date().toISOString(),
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

describe("formatStepId", () => {
  it("pads 1 and 12, does not pad 123, and throws on 0 and -1", () => {
    expect(formatStepId(1)).toBe("S-01");
    expect(formatStepId(12)).toBe("S-12");
    expect(formatStepId(123)).toBe("S-123");

    expect(() => formatStepId(0)).toThrow(RangeError);
    expect(() => formatStepId(-1)).toThrow(RangeError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1.5])("rejects %s", (n) => {
    expect(() => formatStepId(n)).toThrow(RangeError);
  });
});

describe("validateEvent formats", () => {
  it.each(["banana", "", "S-1", "S-00", "S-001", "S-1.5", "s-01", "S-01 "])(
    "rejects step id '%s'",
    (stepId) => {
      expect(() => validateEvent({ ...baseEvent, stepId })).toThrowError(/stepId/);
    }
  );

  it.each(["S-01", "S-10", "S-123"])("accepts step id '%s'", (stepId) => {
    expect(validateEvent({ ...baseEvent, stepId }).stepId).toBe(stepId);
  });

  it.each(["nonsense", "", "2026-01-02", "2026-02-30T00:00:00.000Z", "2026-01-02T00:00:00.000"])(
    "rejects timestamp '%s'",
    (ts) => {
      expect(() => validateEvent({ ...baseEvent, ts })).toThrowError(/ts/);
    }
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects %s as a token count or cost",
    (n) => {
      expect(() => validateEvent({ ...baseEvent, tokens: n })).toThrowError(/tokens/);
      expect(() => validateEvent({ ...baseEvent, costUsd: n })).toThrowError(/costUsd/);
    }
  );
});

describe("validateEvent code-changing actions", () => {
  it.each([...CODE_CHANGING_ACTIONS])("'%s' needs a change, alone or with an object", (verb) => {
    for (const action of [verb, `${verb} file`, `${verb.toUpperCase()} file`]) {
      expect(() => validateEvent({ ...baseEvent, action })).toThrowError(/change description/i);
      const described = { ...baseEvent, action, change: "removed an unused import" };
      expect(validateEvent(described)).toBe(described);
    }
  });

  it("covers 'edit file'", () => {
    expect(() => validateEvent({ ...baseEvent, action: "edit file" })).toThrowError(/change/);
  });

  it.each(["dispatch job", "prefix branch", "enter patched"])(
    "'%s' does not need a change",
    (action) => {
      const event = { ...baseEvent, action };
      expect(validateEvent(event)).toBe(event);
    }
  );
});

describe("validateEvent basics", () => {
  it("a valid event round-trips through validateEvent unchanged", () => {
    expect(validateEvent(baseEvent)).toBe(baseEvent);
  });

  it("a missing field is rejected and the message names that field", () => {
    const eventWithoutStepId = Object.fromEntries(
      Object.entries(baseEvent).filter(([key]) => key !== "stepId")
    );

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
      result: "refused",
      gateVerdict: "not_run",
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
      agent: "worker",
      action: "check",
      issueKey: null,
      ruleId: null,
      gateVerdict: "passed",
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
      agent: "worker",
      action: "check",
      issueKey: null,
      ruleId: null,
      gateVerdict: "passed",
      commitSha: null,
      prUrl: null,
      tokens: null,
      costUsd: null,
      change: newlineChange
    };

    expect(() => validateEvent(event)).toThrowError(/change/);
  });
});
