import { describe, expect, it } from "vitest";

import path from "node:path";
import { readFile } from "node:fs/promises";

import { validateEvent } from "../../src/core/events.js";

type FixtureName =
  | "clean-night.jsonl"
  | "crash-night.jsonl"
  | "refusal-heavy.jsonl"
  | "downshift-night.jsonl";

const fixtures: FixtureName[] = [
  "clean-night.jsonl",
  "crash-night.jsonl",
  "refusal-heavy.jsonl",
  "downshift-night.jsonl"
];

function loadLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

function stepNumber(stepId: string): number {
  const match = /^S-(\d{2,})$/.exec(stepId);
  if (!match) {
    throw new Error(`Unexpected stepId format: ${stepId}`);
  }
  return Number(match[1]);
}

describe("fixtures", () => {
  for (const fixture of fixtures) {
    it(fixture, async () => {
      const filePath = path.join(process.cwd(), "test", "fixtures", fixture);
      const raw = await readFile(filePath, "utf8");
      const lines = loadLines(raw);

      const events = lines.map((line) => {
        const parsed: unknown = JSON.parse(line);
        return validateEvent(parsed);
      });

      let prevTs: number | undefined;
      for (const [i, event] of events.entries()) {
        expect(stepNumber(event.stepId)).toBe(i + 1);

        const currTs = new Date(event.ts).getTime();
        if (prevTs !== undefined) {
          expect(currTs).toBeGreaterThan(prevTs);
        }
        prevTs = currTs;

        if (event.result === "refused") {
          expect(event.commitSha).toBeNull();
          expect(event.prUrl).toBeNull();
        }
      }
    });
  }
});
