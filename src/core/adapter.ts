import path from "node:path";
import { readdir, readFile, stat } from "node:fs/promises";

import type { Bucket } from "./jobState.js";

export interface Adapter {
  readonly language: string;
  readonly detect: readonly string[];
  readonly install: string;
  readonly test: string;
  readonly coverage: { readonly format: string; readonly path: string };
  readonly sensitivePaths: readonly string[];
  readonly ruleOverrides: Readonly<Record<string, Bucket>>;
}

const bucketValues = new Set<Bucket>(["AUTO", "PROPOSE", "REFUSE"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null) return false;
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) return false;
  return true;
}

function fail(filename: string, field: string): never {
  throw new Error(`Invalid adapter manifest ${filename}: bad field ${field}`);
}

function readStringField(obj: Record<string, unknown>, key: string, filename: string): string {
  const v = obj[key];
  if (typeof v !== "string") fail(filename, key);
  return v;
}

function readStringArrayField(obj: Record<string, unknown>, key: string, filename: string): readonly string[] {
  const v = obj[key];
  if (!Array.isArray(v)) fail(filename, key);
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") fail(filename, key);
    out.push(item);
  }
  return out;
}

function readCoverageField(obj: Record<string, unknown>, key: string, filename: string): {
  readonly format: string;
  readonly path: string;
} {
  const v = obj[key];
  if (!isRecord(v)) fail(filename, key);

  const format = readStringField(v, "format", filename);
  const p = readStringField(v, "path", filename);

  return { format, path: p };
}

function readRuleOverridesField(
  obj: Record<string, unknown>,
  key: string,
  filename: string
): Readonly<Record<string, Bucket>> {
  const v = obj[key];
  if (!isRecord(v)) fail(filename, key);

  const out: Record<string, Bucket> = {};
  for (const [k, rv] of Object.entries(v)) {
    if (typeof rv !== "string") fail(filename, key);
    if (!bucketValues.has(rv as Bucket)) fail(filename, key);
    out[k] = rv as Bucket;
  }

  return out;
}

function validateAdapterManifest(value: unknown, filename: string): Adapter {
  if (!isRecord(value)) fail(filename, "root");

  const language = readStringField(value, "language", filename);
  const detect = readStringArrayField(value, "detect", filename);
  const install = readStringField(value, "install", filename);
  const test = readStringField(value, "test", filename);
  const coverage = readCoverageField(value, "coverage", filename);
  const sensitivePaths = readStringArrayField(value, "sensitivePaths", filename);
  const ruleOverrides = readRuleOverridesField(value, "ruleOverrides", filename);

  return {
    language,
    detect,
    install,
    test,
    coverage,
    sensitivePaths,
    ruleOverrides
  };
}

async function loadAndValidateManifest(filePath: string): Promise<{ filename: string; adapter: Adapter }> {
  const filename = path.basename(filePath);
  const raw = await readFile(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  return { filename, adapter: validateAdapterManifest(parsed, filename) };
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (err) {
    if (err instanceof Error && "code" in err) {
      const anyErr = err as { code?: unknown };
      if (anyErr.code === "ENOENT") return false;
    }
    return false;
  }
}

function neededManifestNamesFromRepo(): readonly string[] {
  return ["adapters/typescript.json"];
}

async function loadManifests(
  adaptersDir: string
): Promise<{ checked: readonly string[]; manifests: Array<{ filename: string; adapter: Adapter }> }> {
  const entries = await readdir(adaptersDir, { withFileTypes: true });
  const jsonFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => e.name);

  const manifests: Array<{ filename: string; adapter: Adapter }> = [];
  for (const f of jsonFiles) {
    const filePath = path.join(adaptersDir, f);
    manifests.push(await loadAndValidateManifest(filePath));
  }

  return { checked: jsonFiles, manifests };
}

async function adapterMatches(
  adapter: Adapter,
  targetRepo: string
): Promise<boolean> {
  for (const detectFile of adapter.detect) {
    const markerPath = path.join(targetRepo, detectFile);
    if (await fileExists(markerPath)) return true;
  }

  return false;
}

function matchesToAmbiguousError(matches: ReadonlyArray<{ adapter: Adapter }>): Error {
  const langs = matches.map((m) => m.adapter.language).join(", ");
  return new Error(`Ambiguous adapter match: ${langs}`);
}

function noMatchError(checked: ReadonlyArray<string>): Error {
  const checkedStr = checked.length === 0 ? "(none)" : checked.join(", ");
  const needed = neededManifestNamesFromRepo();
  return new Error(
    `No adapter matched. Checked manifests: ${checkedStr}. ${needed.join(", ")}`
  );
}

export async function loadAdapter(adaptersDir: string, targetRepo: string): Promise<Adapter> {
  const { checked, manifests } = await loadManifests(adaptersDir);

  const matches: Array<{ filename: string; adapter: Adapter }> = [];
  for (const m of manifests) {
    if (await adapterMatches(m.adapter, targetRepo)) matches.push(m);
  }

  if (matches.length === 0) throw noMatchError(checked);
  if (matches.length > 1) throw matchesToAmbiguousError(matches);

  const only = matches[0];
  if (only === undefined) throw new Error("Unreachable: adapter match missing");
  return only.adapter;
}
