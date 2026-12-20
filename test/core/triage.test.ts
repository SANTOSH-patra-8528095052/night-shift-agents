import { expect, it, vi } from "vitest";

import { triage as decide } from "../../src/core/triage.js";
import type { SonarIssue } from "../../src/sonar/client.js";
import type { TriageDecision, TriageInput } from "../../src/core/triage.js";

function makeIssue(overrides: Partial<SonarIssue>): SonarIssue {
  return {
    key: "ISSUE-1",
    rule: "rule-1",
    type: "BUG",
    severity: "MAJOR",
    tags: [],
    impacts: [],
    component: "src/app.ts",
    line: 1,
    message: "msg",
    ...overrides
  };
}

function tagListToReasonHas(reason: string, clause: number, matched: string): void {
  expect(reason).toContain("Clause " + String(clause) + ":");
  expect(reason).toContain(matched);
}

async function loadTriagerForIoSpy(): Promise<{
  triage: (input: TriageInput) => TriageDecision;
  configReads: readonly string[];
  fetchSpy: unknown;
  restore: () => void;
}> {
  vi.resetModules();
  const configReads: string[] = [];

  vi.doMock("node:fs", async () => {
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");

    return {
      ...actual,
      readFileSync: (file: string, encoding: "utf8"): string => {
        configReads.push(file);
        const res = actual.readFileSync(file, encoding);
        if (typeof res !== "string") {
          throw new Error("unexpected readFileSync return type");
        }
        return res;
      }
    };
  });

  const fetchSpy = vi.fn(() => {
    throw new Error("network not allowed");
  });

  const origFetch: typeof fetch = globalThis.fetch;
  globalThis.fetch = fetchSpy;

  const mod = await import("../../src/core/triage.js");

  return {
    triage: mod.triage,
    configReads,
    fetchSpy,
    restore: (): void => {
      globalThis.fetch = origFetch;
      
    }
  };
}

/** An issue that reaches AUTO unless the overrides stop it. */
function decideUnused(issue: Partial<SonarIssue>, rest: Partial<TriageInput> = {}): TriageDecision {
  return decide({
    issue: makeIssue({ type: "CODE_SMELL", tags: ["unused"], ...issue }),
    hasCoverage: true,
    sensitivePaths: [],
    ruleOverrides: { "rule-1": "AUTO" },
    ...rest
  });
}

it("the unused baseline is AUTO", () => {
  expect(decideUnused({}).bucket).toBe("AUTO");
});

it.each([
  "security", "Security", "cwe", "CWE-79", "owasp-a3", "OWASP-top10-2021-a1", "cert",
  "sans-top25-risky", "pcidss", "former-hotspot", "sql-injection"
])("refuses the tag %s even with an AUTO override", (tag) => {
  const decision = decideUnused({ tags: ["unused", tag] });
  expect(decision.bucket).toBe("REFUSE");
  expect(decision.clause).toBe(1);
  expect(decision.reason).toContain(tag);
});

it.each(["VULNERABILITY", "SECURITY_HOTSPOT", "UNKNOWN"] as const)("refuses type %s", (type) => {
  const decision = decideUnused({ type });
  expect(decision.bucket).toBe("REFUSE");
  expect(decision.reason).toContain(type);
});

it.each(["SECURITY", "security", "SOMETHING_NEW"])("refuses a %s impact among others", (quality) => {
  const impacts = [
    { softwareQuality: "MAINTAINABILITY", severity: "LOW" },
    { softwareQuality: quality, severity: "LOW" }
  ];
  const decision = decideUnused({ impacts });
  expect(decision.bucket).toBe("REFUSE");
  expect(decision.clause).toBe(1);
});

it.each([
  ["**/auth/**", "auth/login.ts"],
  ["**/auth/**", "src/Auth/login.ts"],
  ["*auth*", "src/auth.ts"],
  ["*auth*", "src/myAuth/deep/file.ts"],
  ["src/*.ts", "src\\app.ts"],
  ["a?.ts", "lib/ab.ts"]
])("sensitive pattern %s catches %s despite an AUTO override", (pattern, component) => {
  const decision = decideUnused({ component }, { sensitivePaths: [pattern] });
  expect(decision.bucket).toBe("REFUSE");
  expect(decision.clause).toBe(2);
});

it.each([
  ["**/auth/**", "src/author/x.ts"],
  ["src/*.ts", "src/deep/app.ts"],
  ["a.ts", "src/abts"]
])("sensitive pattern %s leaves %s alone", (pattern, component) => {
  expect(decideUnused({ component }, { sensitivePaths: [pattern] }).bucket).toBe("AUTO");
});

it("an uncovered file stays REFUSE with an AUTO override", () => {
  expect(decideUnused({}, { hasCoverage: false }).clause).toBe(3);
});

it.each(["REFUSE", "PROPOSE"] as const)("a %s override beats the unused tag", (bucket) => {
  const decision = decideUnused({}, { ruleOverrides: { "rule-1": bucket } });
  expect(decision.bucket).toBe(bucket);
  expect(decision.clause).toBe(5);
});

it("does not read overrides from the object prototype", () => {
  const decision = decideUnused({ rule: "constructor", tags: [] }, { ruleOverrides: {} });
  expect(decision.bucket).toBe("PROPOSE");
});

it("clause 1: security tag forces REFUSE even for covered CODE_SMELL", async () => {
    const { triage, restore, configReads, fetchSpy } = await loadTriagerForIoSpy();
    try {
      const issue = makeIssue({
        type: "CODE_SMELL",
        tags: ["security", "unused"],
        component: "src/app.ts"
      });

      const decision = triage({
        issue,
        hasCoverage: true,
        sensitivePaths: [],
        ruleOverrides: {}
      });

      expect(decision.bucket).toBe("REFUSE");
      expect(decision.clause).toBe(1);
      tagListToReasonHas(decision.reason, 1, "security");

      // No extra IO / network after module load.
      expect(fetchSpy).toHaveBeenCalledTimes(0);
      expect(configReads).toHaveLength(1);
    } finally {
      restore();
    }
  });

  it("clause 2: ** glob matches at any depth -> REFUSE", async () => {
    const { triage, restore, configReads, fetchSpy } = await loadTriagerForIoSpy();
    try {
      const issue = makeIssue({
        type: "BUG",
        component: "a/b/secrets/file.txt",
        tags: []
      });

      const decision = triage({
        issue,
        hasCoverage: true,
        sensitivePaths: ["**/secrets/**"],
        ruleOverrides: {}
      });

      expect(decision.bucket).toBe("REFUSE");
      expect(decision.clause).toBe(2);
      tagListToReasonHas(decision.reason, 2, "**/secrets/**");

      expect(fetchSpy).toHaveBeenCalledTimes(0);
      expect(configReads).toHaveLength(1);
      expect(configReads[0]).toContain("config");
      expect(configReads[0]).toContain("triage.json");
    } finally {
      restore();
    }
  });

  it("clause 3: no coverage forces REFUSE even if rule override would be AUTO", async () => {
    const { triage, restore, configReads, fetchSpy } = await loadTriagerForIoSpy();
    try {
      const issue = makeIssue({
        type: "BUG",
        rule: "my-rule",
        tags: []
      });

      const decision = triage({
        issue,
        hasCoverage: false,
        sensitivePaths: [],
        ruleOverrides: { "my-rule": "AUTO" }
      });

      expect(decision.bucket).toBe("REFUSE");
      expect(decision.clause).toBe(3);
      tagListToReasonHas(decision.reason, 3, "hasCoverage=false");

      expect(fetchSpy).toHaveBeenCalledTimes(0);
      expect(configReads).toHaveLength(1);
      expect(configReads[0]).toContain("config");
      expect(configReads[0]).toContain("triage.json");
    } finally {
      restore();
    }
  });

  it("clause 4: CODE_SMELL with unused tag and coverage -> AUTO", async () => {
    const { triage, restore } = await loadTriagerForIoSpy();
    try {
      const issue = makeIssue({
        type: "CODE_SMELL",
        tags: ["unused"],
        component: "src/app.ts"
      });

      const decision = triage({
        issue,
        hasCoverage: true,
        sensitivePaths: [],
        ruleOverrides: {}
      });

      expect(decision.bucket).toBe("AUTO");
      expect(decision.clause).toBe(4);
      tagListToReasonHas(decision.reason, 4, "unused");
    } finally {
      restore();
    }
  });

  it("clause 5: rule override -> configured bucket", async () => {
    const { triage, restore } = await loadTriagerForIoSpy();
    try {
      const issue = makeIssue({
        type: "BUG",
        rule: "my-rule",
        tags: [],
        component: "src/app.ts"
      });

      const decision = triage({
        issue,
        hasCoverage: true,
        sensitivePaths: [],
        ruleOverrides: { "my-rule": "REFUSE" }
      });

      expect(decision.bucket).toBe("REFUSE");
      expect(decision.clause).toBe(5);
      tagListToReasonHas(decision.reason, 5, "my-rule");
      tagListToReasonHas(decision.reason, 5, "REFUSE");
    } finally {
      restore();
    }
  });

  it("clause 6: default -> PROPOSE", async () => {
    const { triage, restore } = await loadTriagerForIoSpy();
    try {
      const issue = makeIssue({
        type: "BUG",
        rule: "some-rule",
        tags: [],
        component: "src/app.ts"
      });

      const decision = triage({
        issue,
        hasCoverage: true,
        sensitivePaths: [],
        ruleOverrides: {}
      });

      expect(decision.bucket).toBe("PROPOSE");
      expect(decision.clause).toBe(6);
      expect(decision.reason).toContain("Clause 6:");
    } finally {
      restore();
    }
  });
