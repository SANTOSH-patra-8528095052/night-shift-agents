import { readFile } from "node:fs/promises";

import { isModeName, type ModelRate, type ModeName, type Modes } from "../core/budget.js";
import { isRecord } from "../core/jobStore.js";

export interface NightConfig {
  readonly sonar: { readonly url: string; readonly organization: string; readonly projectKey: string };
  readonly target: { readonly repository: string; readonly remoteUrl: string };
  readonly gate: { readonly intervalMs: number; readonly maxPolls: number };
  readonly tirion: { readonly executable: string; readonly timeoutMs: number };
  readonly ghPath: string;
  /** The repository whose gh-pages branch holds the latest report. Nothing is published without it. */
  readonly pages?: { readonly repository: string };
  readonly testTimeoutMs: number;
  readonly defaultMode: ModeName;
  readonly modes: Modes;
  readonly rates: Readonly<Record<string, ModelRate>>;
}

const requiredStrings = [
  "sonar.url", "sonar.organization", "sonar.projectKey",
  "target.repository", "target.remoteUrl", "tirion.executable", "ghPath"
];
const requiredNumbers = ["gate.intervalMs", "gate.maxPolls", "tirion.timeoutMs", "testTimeoutMs"];

function at(value: unknown, dotted: string): unknown {
  return dotted.split(".").reduce<unknown>((node, key) => (isRecord(node) ? node[key] : undefined), value);
}

function isPositive(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function badModeField(value: unknown, name: string): string | null {
  const mode = at(value, `modes.${name}`);
  const strikes = at(mode, "strikes");
  const ok =
    isPositive(at(mode, "capUsd")) &&
    isPositive(at(mode, "maxFileTokens")) &&
    (strikes === 1 || strikes === 2 || strikes === 3) &&
    typeof at(mode, "propose") === "boolean";
  if (!ok) return `modes.${name}`;
  const models = ["AUTO", "PROPOSE"].map((bucket) => at(mode, `models.${bucket}`));
  const priced = models.every((model) => typeof model === "string" && isPositive(rateOf(value, model)));
  return priced ? null : `rates for modes.${name}`;
}

function rateOf(value: unknown, model: string): unknown {
  const rates = at(value, "rates");
  return isRecord(rates) ? at(rates[model], "baseUsd") : undefined;
}

export function parseConfig(value: unknown): NightConfig {
  const bad =
    requiredStrings.find((key) => typeof at(value, key) !== "string") ??
    requiredNumbers.find((key) => !isPositive(at(value, key))) ??
    (isModeName(at(value, "defaultMode")) ? undefined : "defaultMode") ??
    ["thrifty", "balanced", "overdrive"].map((name) => badModeField(value, name)).find((field) => field !== null);
  if (bad !== undefined) throw new Error(`Invalid night config: ${bad}`);
  // Every field the agents read was checked above.
  return value as NightConfig;
}

export async function loadConfig(file: string): Promise<NightConfig> {
  return parseConfig(JSON.parse(await readFile(file, "utf8")));
}
