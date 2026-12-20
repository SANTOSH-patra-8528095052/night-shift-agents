import path from "node:path";
import { readFile } from "node:fs/promises";

import type { Adapter } from "./adapter.js";

export interface CoverageReport {
  /** True only when the report shows at least one executed line in this file. */
  hasCoverage(repoRelativePath: string): boolean;
}

const WINDOWS_ABSOLUTE = /^[A-Za-z]:\//;

function normalize(file: string): string {
  return path.posix.normalize(file.trim().replaceAll("\\", "/"));
}

/** Builds a function that gives each file in the repo one key, or null for any other path. */
function createKeyOf(repoRoot: string): (file: string) => string | null {
  const root = normalize(`${repoRoot}/`);
  const ignoreCase = WINDOWS_ABSOLUTE.test(root);
  const fold = (text: string): string => (ignoreCase ? text.toLowerCase() : text);
  const foldedRoot = fold(root);

  return (file) => {
    const key = fold(normalize(file));
    if (key.startsWith(foldedRoot)) return key.slice(foldedRoot.length);

    const outside = key.startsWith("/") || key.startsWith("..") || WINDOWS_ABSOLUTE.test(key);
    return outside ? null : key;
  };
}

/** Line records look like "DA:<line>,<hits>" with an optional checksum. */
function isExecutedLine(record: string): boolean {
  return record.startsWith("DA:") && Number(record.split(",")[1]) > 0;
}

export function parseLcov(text: string, repoRoot: string): CoverageReport {
  const keyOf = createKeyOf(repoRoot);
  const covered = new Set<string>();
  let current: string | null = null;

  for (const line of text.split("\n")) {
    const record = line.trim();
    if (record.startsWith("SF:")) current = keyOf(record.slice(3));
    else if (record === "end_of_record") current = null;
    else if (current !== null && isExecutedLine(record)) covered.add(current);
  }

  return {
    hasCoverage: (file): boolean => {
      const key = keyOf(file);
      return key !== null && covered.has(key);
    }
  };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Reads the report the adapter names. A missing report means nothing is covered. */
export async function loadCoverage(
  repoRoot: string,
  coverage: Adapter["coverage"]
): Promise<CoverageReport> {
  if (coverage.format !== "lcov") {
    throw new Error(`Unsupported coverage format ${coverage.format}`);
  }
  try {
    return parseLcov(await readFile(path.resolve(repoRoot, coverage.path), "utf8"), repoRoot);
  } catch (error) {
    if (isMissingFile(error)) return parseLcov("", repoRoot);
    throw error;
  }
}
