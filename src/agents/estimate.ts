import { readFile } from "node:fs/promises";
import path from "node:path";

import { loadAdapter } from "../core/adapter.js";
import { estimateFileTokens } from "../core/budget.js";
import type { CoverageReport } from "../core/coverage.js";
import { openPrLedger } from "../core/prLedger.js";
import type { ProjectedJob } from "../core/projection.js";
import { triage } from "../core/triage.js";
import type { Scenario } from "../report/modes.js";
import type { NightConfig } from "./config.js";
import type { NightServices } from "./context.js";
import { byRisk, freshCoverage } from "./planner.js";

export interface EstimateOptions {
  readonly config: NightConfig;
  readonly services: NightServices;
  readonly dataDir: string;
  readonly adaptersDir: string;
  /** A clone used only for estimating, so a working night's clone is never touched. */
  readonly repoDir: string;
  /** Makes sure that clone is there. */
  readonly prepare?: () => Promise<void>;
}

/** Counts now, so the first page does not wait for the target's tests, and says what was found. */
export function countAtStart(estimate: () => Promise<Scenario>, say: (text: string) => void): Promise<void> {
  say("Running the target's tests to count what is safe to fix...");
  return estimate().then(
    (scenario) => { say(scenario.note); },
    (error: unknown) => { say(`Could not count the issues: ${error instanceof Error ? error.message : String(error)}`); }
  );
}

/**
 * Prices tonight's open issues the way the planner will sort them. Coverage is measured by running
 * the target's tests, as a report committed to the target may be older than its files. It is
 * measured again only when the list of open issues changes.
 */
export function createEstimator(options: EstimateOptions): () => Promise<Scenario> {
  const { config, services, repoDir } = options;
  let measured: { issues: string; coverage: Promise<CoverageReport> } | null = null;

  return async () => {
    await options.prepare?.();
    const open = await services.sonar.fetchOpenIssues(config.sonar.projectKey);
    const adapter = await loadAdapter(options.adaptersDir, repoDir);
    const issues = open.map((issue) => issue.key).toSorted((a, b) => a.localeCompare(b)).join(",");
    if (measured?.issues !== issues) {
      const paths = { dataDir: options.dataDir, adaptersDir: options.adaptersDir, repoDir };
      measured = { issues, coverage: freshCoverage({ config, services, adapter, paths }) };
    }
    const coverage = await measured.coverage.catch((error: unknown) => {
      measured = null;
      throw error;
    });
    const ledger = await openPrLedger(path.join(options.dataDir, "state", "pr-ledger.json"));
    const sorted = open
      .filter((issue) => ledger.get(issue.key) === null)
      .map((issue) => ({
        filePath: issue.component,
        bucket: triage({
          issue,
          hasCoverage: coverage.hasCoverage(issue.component),
          sensitivePaths: adapter.sensitivePaths,
          ruleOverrides: adapter.ruleOverrides
        }).bucket
      }))
      .toSorted(byRisk);
    const jobs: ProjectedJob[] = [];
    for (const { bucket, filePath } of sorted) {
      if (bucket === "REFUSE") continue;
      jobs.push({ bucket, fileTokens: estimateFileTokens(await readFile(path.join(repoDir, filePath), "utf8")) });
    }
    return { note: `${String(open.length)} open issues in SonarQube now, ${String(jobs.length)} safe to fix.`, jobs };
  };
}
