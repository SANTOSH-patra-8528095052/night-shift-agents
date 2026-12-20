import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { SonarIssue } from "../sonar/client.js";
import type { Bucket } from "./jobState.js";

export interface TriageInput {
  readonly issue: SonarIssue;
  readonly hasCoverage: boolean;
  readonly sensitivePaths: readonly string[];
  readonly ruleOverrides: Readonly<Record<string, Bucket>>;
}

export interface TriageDecision {
  readonly bucket: Bucket;
  readonly reason: string;
  readonly clause: number;
}

type TriageConfig = {
  readonly safeTypes: readonly string[];
  readonly safeImpacts: readonly string[];
  readonly securityTags: readonly string[];
  readonly unusedTags: readonly string[];
};

const CONFIG_KEYS: readonly string[] = ["safeTypes", "safeImpacts", "securityTags", "unusedTags"];

const CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../config/triage.json"
);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null) return false;
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) return false;
  return true;
}

function validateStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`Invalid triage config: ${field} must be a non-empty array`);
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new Error(`Invalid triage config: ${field} must be an array of strings`);
    }
    out.push(item);
  }
  return out;
}

function loadTriageConfig(): TriageConfig {
  const raw = readFileSync(CONFIG_PATH, "utf8");
  const parsed: unknown = JSON.parse(raw);

  if (!isRecord(parsed)) {
    throw new Error("Invalid triage config: root must be an object");
  }

  const unexpected = Object.keys(parsed).filter((key) => !CONFIG_KEYS.includes(key));
  if (unexpected.length > 0) {
    throw new Error(`Invalid triage config: unexpected keys ${unexpected.join(", ")}`);
  }

  return {
    safeTypes: validateStringArray(parsed.safeTypes, "safeTypes"),
    safeImpacts: validateStringArray(parsed.safeImpacts, "safeImpacts"),
    securityTags: validateStringArray(parsed.securityTags, "securityTags"),
    unusedTags: validateStringArray(parsed.unusedTags, "unusedTags")
  };
}

const triageConfig: TriageConfig = loadTriageConfig();

function globTokenToRegex(token: string): string {
  switch (token) {
    case "**/":
      return "(?:.*/)?";
    case "**":
      return ".*";
    case "*":
      return "[^/]*";
    case "?":
      return "[^/]";
    default:
      return `\\${token}`;
  }
}

/**
 * Matches without regard to case. As in .gitignore, a pattern with no slash is tested
 * against each folder and file name, so "*auth*" catches "auth/x.ts" and "src/OAuth.ts".
 */
function globMatches(patternRaw: string, valueRaw: string): boolean {
  const pattern = patternRaw.replaceAll("\\", "/");
  const value = valueRaw.replaceAll("\\", "/");

  const source = pattern.replace(/\*\*\/|\*\*|[*?.+^${}()|[\]]/g, globTokenToRegex);
  const regex = new RegExp(`^${source}$`, "i");
  const candidates = pattern.includes("/") ? [value] : value.split("/");
  return candidates.some((candidate) => regex.test(candidate));
}

function matchesAnyTag(tags: readonly string[], patterns: readonly string[]): string | null {
  return tags.find((tag) => patterns.some((pattern) => globMatches(pattern, tag))) ?? null;
}

function findUnsafeImpact(issue: SonarIssue): string | null {
  const unsafe = issue.impacts.find(
    (impact) => !triageConfig.safeImpacts.includes(impact.softwareQuality)
  );
  return unsafe?.softwareQuality ?? null;
}

function clause1(input: TriageInput): TriageDecision | null {
  const issue = input.issue;

  if (!triageConfig.safeTypes.includes(issue.type)) {
    return {
      bucket: "REFUSE",
      clause: 1,
      reason: "Clause 1: issue type is not on the safe list: " + issue.type
    };
  }

  const unsafeImpact = findUnsafeImpact(issue);
  if (unsafeImpact !== null) {
    return {
      bucket: "REFUSE",
      clause: 1,
      reason: "Clause 1: impact is not on the safe list: " + unsafeImpact
    };
  }

  const securityTag = matchesAnyTag(issue.tags, triageConfig.securityTags);
  if (securityTag === null) return null;

  return {
    bucket: "REFUSE",
    clause: 1,
    reason: "Clause 1: security tag matched " + securityTag
  };
}

function clause2(input: TriageInput): TriageDecision | null {
  const issue = input.issue;

  for (const sensitive of input.sensitivePaths) {
    if (!globMatches(sensitive, issue.component)) continue;

    return {
      bucket: "REFUSE",
      clause: 2,
      reason: "Clause 2: component matched glob " + sensitive
    };
  }

  return null;
}

function clause3(input: TriageInput): TriageDecision | null {
  if (input.hasCoverage) return null;

  return {
    bucket: "REFUSE",
    clause: 3,
    reason: "Clause 3: no coverage (hasCoverage=false)"
  };
}

function clause4(input: TriageInput): TriageDecision | null {
  const issue = input.issue;
  if (issue.type !== "CODE_SMELL") return null;

  const unusedTag = matchesAnyTag(issue.tags, triageConfig.unusedTags);
  if (unusedTag === null) return null;

  return {
    bucket: "AUTO",
    clause: 4,
    reason: "Clause 4: unused tag matched " + unusedTag
  };
}

function clause5(input: TriageInput): TriageDecision | null {
  const issue = input.issue;
  if (!Object.hasOwn(input.ruleOverrides, issue.rule)) return null;
  const overridden = input.ruleOverrides[issue.rule];
  if (overridden === undefined) return null;

  return {
    bucket: overridden,
    clause: 5,
    reason: "Clause 5: rule override matched " + issue.rule + " -> " + overridden
  };
}

export function triage(input: TriageInput): TriageDecision {
  const c1 = clause1(input);
  if (c1 !== null) return c1;

  const c2 = clause2(input);
  if (c2 !== null) return c2;

  const c3 = clause3(input);
  if (c3 !== null) return c3;

  // An override corrects the generic rule, so clause 5 runs before clause 4.
  const c5 = clause5(input);
  if (c5 !== null) return c5;

  const c4 = clause4(input);
  if (c4 !== null) return c4;

  return {
    bucket: "PROPOSE",
    clause: 6,
    reason: "Clause 6: no match for clauses 1-5"
  };
}
