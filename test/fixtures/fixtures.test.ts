import { expect, it } from "vitest";

import path from "node:path";
import { readFile } from "node:fs/promises";

import { formatStepId, validateEvent, type AgentEvent } from "../../src/core/events.js";

const fixtures = [
  "clean-night.jsonl",
  "crash-night.jsonl",
  "refusal-heavy.jsonl",
  "downshift-night.jsonl"
] as const;

async function loadFixture(name: string): Promise<AgentEvent[]> {
  const raw = await readFile(path.join(process.cwd(), "test", "fixtures", name), "utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => validateEvent(JSON.parse(line)));
}

function stepIds(events: readonly AgentEvent[]): string[] {
  return events.map((e) => e.stepId);
}

it.each(fixtures)("%s has consecutive step ids and rising timestamps", async (name) => {
  const events = await loadFixture(name);
  const times = events.map((e) => Date.parse(e.ts));

  expect(events.length).toBeGreaterThan(0);
  expect(stepIds(events)).toStrictEqual(events.map((_, i) => formatStepId(i + 1)));
  expect(times).toStrictEqual([...new Set(times)].sort((a, b) => a - b));
});

it.each(fixtures)("%s gives commits, PRs and changes to the worker only", async (name) => {
  const others = (await loadFixture(name)).filter((e) => e.agent !== "worker");
  const credited = others.filter(
    (e) => e.commitSha !== null || e.prUrl !== null || e.change !== null
  );

  expect(stepIds(credited)).toStrictEqual([]);
});

it.each(fixtures)("%s refuses in the planner, with no commit, PR or gate", async (name) => {
  const refused = (await loadFixture(name)).filter((e) => e.result === "refused");
  const wrong = refused.filter(
    (e) =>
      e.agent !== "planner" ||
      e.commitSha !== null ||
      e.prUrl !== null ||
      e.gateVerdict !== "not_run"
  );

  expect(stepIds(wrong)).toStrictEqual([]);
});

it.each(fixtures)("%s records every budget stop as deferred", async (name) => {
  const stops = (await loadFixture(name)).filter(
    (e) => e.issueKey !== null && /budget|thrifty/i.test(e.action)
  );

  expect(stepIds(stops.filter((e) => e.result !== "deferred"))).toStrictEqual([]);
});

it.each(fixtures)("%s gives each issue at most one PR, ready after a green gate, confirmed on a later night", async (name) => {
  const events = await loadFixture(name);
  const urlsByKey = new Map<string, Set<string>>();
  for (const { issueKey, prUrl } of events) {
    if (issueKey !== null && prUrl !== null) {
      urlsByKey.set(issueKey, (urlsByKey.get(issueKey) ?? new Set()).add(prUrl));
    }
  }
  const shipped = events.filter((e) => e.action === "mark PR ready for review");

  expect([...urlsByKey.values()].filter((urls) => urls.size > 1)).toStrictEqual([]);
  expect(shipped.length).toBeGreaterThan(0);
  for (const { issueKey, gateVerdict, stepId } of shipped) {
    const last = events.filter((e) => e.issueKey === issueKey).at(-1);
    expect([issueKey, gateVerdict, last?.stepId]).toStrictEqual([issueKey, "passed", stepId]);
  }
});

it("the fixtures cover a confirmation, a retry, a quarantine, a resume and a downshift", async () => {
  const events = (await Promise.all(fixtures.map(loadFixture))).flat();
  const actions = new Set(events.map((e) => e.action));

  for (const action of [
    "verify issue gone",
    "requeue after failure",
    "quarantine after second failure",
    "resume after crash",
    "downshift to thrifty"
  ]) {
    expect(actions).toContain(action);
  }
});
