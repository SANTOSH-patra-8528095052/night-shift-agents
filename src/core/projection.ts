import { estimateCostUsd, modelFor, type ModelRate, type ModeName, type Modes } from "./budget.js";

/** A job that triage let through: its class and the size of its file. */
export interface ProjectedJob {
  readonly bucket: "AUTO" | "PROPOSE";
  readonly fileTokens: number;
}

export interface Projection {
  readonly attempted: number;
  readonly deferred: number;
  /** One attempt per job, at the configured rates. */
  readonly costUsd: number;
  /** Every attempted job using all its strikes, never above the cap. */
  readonly worstUsd: number;
  readonly downshifted: boolean;
}

const lower: Readonly<Record<ModeName, ModeName>> = { overdrive: "balanced", balanced: "thrifty", thrifty: "thrifty" };

/** Walks the queue with the worker's rules: class, file size, money left, one downshift at 80%. */
export function project(
  jobs: readonly ProjectedJob[],
  start: ModeName,
  modes: Modes,
  rates: Readonly<Record<string, ModelRate>>
): Projection {
  const cap = modes[start].capUsd;
  let name = start;
  let costUsd = 0;
  let worstUsd = 0;
  let attempted = 0;
  for (const job of jobs) {
    const mode = modes[name];
    if ((job.bucket === "PROPOSE" && !mode.propose) || job.fileTokens > mode.maxFileTokens) continue;
    const rate = rates[modelFor(mode, job.bucket)];
    if (rate === undefined) throw new Error("No rate for the configured model");
    const estimate = estimateCostUsd(rate, job.fileTokens);
    if (estimate > cap - costUsd) continue;
    attempted += 1;
    costUsd += estimate;
    worstUsd += estimate * mode.strikes;
    if (name === start && costUsd >= cap * 0.8) name = lower[start];
  }
  return { attempted, deferred: jobs.length - attempted, costUsd, worstUsd: Math.min(cap, worstUsd), downshifted: name !== start };
}
