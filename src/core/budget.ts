import { isRecord, readJsonIfPresent, writeJsonAtomic } from "./jobStore.js";
import type { Bucket, StrikeLimit } from "./jobState.js";

export type ModeName = "thrifty" | "balanced" | "overdrive";

export interface ModeConfig {
  readonly capUsd: number;
  readonly strikes: StrikeLimit;
  /** False: PROPOSE issues are deferred, not attempted. */
  readonly propose: boolean;
  /** Model for each issue class. */
  readonly models: { readonly AUTO: string; readonly PROPOSE: string };
  /** Files with more estimated tokens than this are deferred. */
  readonly maxFileTokens: number;
}

export type Modes = Readonly<Record<ModeName, ModeConfig>>;

/** What a job is expected to cost on a model: a fixed part and a part per thousand file tokens. */
export interface ModelRate {
  readonly baseUsd: number;
  readonly perThousandFileTokensUsd: number;
}

export interface BudgetState {
  readonly startMode: ModeName;
  readonly mode: ModeName;
  /** The cap of the starting mode. A downshift never refills or shrinks the wallet. */
  readonly capUsd: number;
  readonly spentUsd: number;
  /** Money set aside for a run that has not reported its cost yet. */
  readonly pending: { readonly issueKey: string; readonly usd: number } | null;
}

export interface Budget {
  state(): BudgetState;
  /** The mode the saved wallet had, when opening it moved the night to another one. */
  readonly switchedFrom: ModeName | null;
  remainingUsd(): number;
  /** Sets money aside before a job. False when it does not fit under the cap. */
  reserve(issueKey: string, estimateUsd: number): Promise<boolean>;
  /** Replaces the reservation with the real cost. An unknown cost keeps the estimate. */
  settle(issueKey: string, costUsd: number | null): Promise<void>;
  /** Drops one mode once 80% of the cap is spent. Returns the new mode, only the first time. */
  downshiftIfNeeded(): Promise<ModeName | null>;
}

const downshiftAt = 0.8;
const lower: Readonly<Record<ModeName, ModeName>> = {
  overdrive: "balanced",
  balanced: "thrifty",
  thrifty: "thrifty"
};

export function isModeName(value: unknown): value is ModeName {
  return value === "thrifty" || value === "balanced" || value === "overdrive";
}

export function estimateFileTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateCostUsd(rate: ModelRate, fileTokens: number): number {
  return rate.baseUsd + (fileTokens / 1000) * rate.perThousandFileTokensUsd;
}

export function modelFor(mode: ModeConfig, bucket: Bucket): string {
  return bucket === "AUTO" ? mode.models.AUTO : mode.models.PROPOSE;
}

function parseState(value: unknown): BudgetState {
  if (isRecord(value) && isModeName(value.startMode) && isModeName(value.mode)) {
    const { capUsd, spentUsd, pending } = value;
    if (typeof capUsd === "number" && typeof spentUsd === "number") {
      return { startMode: value.startMode, mode: value.mode, capUsd, spentUsd, pending: parsePending(pending) };
    }
  }
  // Reading a damaged wallet as a new one would allow overspending.
  throw new Error("Invalid budget checkpoint");
}

function parsePending(value: unknown): BudgetState["pending"] {
  if (value === null) return null;
  if (isRecord(value) && typeof value.issueKey === "string" && typeof value.usd === "number") {
    return { issueKey: value.issueKey, usd: value.usd };
  }
  throw new Error("Invalid budget checkpoint");
}

/** The new mode's rules and cap. What was spent stays spent, so changing mode is never a fresh wallet. */
function replanned(saved: BudgetState, mode: ModeName, modes: Modes): BudgetState {
  return { ...saved, startMode: mode, mode, capUsd: modes[mode].capUsd };
}

/**
 * Opens the night's wallet. A saved one wins over the requested mode, so a restart
 * continues with the same mode and the same money, unless `replan` says the person chose
 * the requested mode. A reservation left by a crash
 * counts as spent: the run may have cost that much.
 */
export async function openBudget(file: string, requested: ModeName, modes: Modes, replan = false): Promise<Budget> {
  const saved = await readJsonIfPresent(file);
  let state: BudgetState =
    saved === undefined
      ? { startMode: requested, mode: requested, capUsd: modes[requested].capUsd, spentUsd: 0, pending: null }
      : parseState(saved);
  const switchedFrom = replan && state.startMode !== requested ? state.startMode : null;
  if (switchedFrom !== null) state = replanned(state, requested, modes);
  const save = async (next: BudgetState): Promise<void> => {
    await writeJsonAtomic(file, next);
    state = next;
  };
  const lost = state.pending?.usd ?? 0;
  await save({ ...state, spentUsd: state.spentUsd + lost, pending: null });
  const remaining = (): number => Math.max(0, state.capUsd - state.spentUsd - (state.pending?.usd ?? 0));

  return {
    state: () => state,
    switchedFrom,
    remainingUsd: remaining,
    async reserve(issueKey, estimateUsd): Promise<boolean> {
      if (estimateUsd > remaining()) return false;
      await save({ ...state, pending: { issueKey, usd: estimateUsd } });
      return true;
    },
    async settle(issueKey, costUsd): Promise<void> {
      if (state.pending?.issueKey !== issueKey) return;
      await save({ ...state, spentUsd: state.spentUsd + (costUsd ?? state.pending.usd), pending: null });
    },
    async downshiftIfNeeded(): Promise<ModeName | null> {
      const next = lower[state.startMode];
      const due = state.spentUsd >= state.capUsd * downshiftAt;
      if (!due || state.mode !== state.startMode || next === state.mode) return null;
      await save({ ...state, mode: next });
      return next;
    }
  };
}
