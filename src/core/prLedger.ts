import path from "node:path";
import { mkdir } from "node:fs/promises";

import {
  assertUniqueKeys,
  createSerializer,
  isRecord,
  readJsonIfPresent,
  writeJsonAtomic
} from "./jobStore.js";

export interface PrRecord {
  readonly issueKey: string;
  readonly branch: string;
  /** null while the PR is reserved but its URL is not known. */
  readonly prUrl: string | null;
}

/**
 * Every PR ever opened, across restarts and nights. Reserve a key before creating its
 * PR and record the URL afterwards. One process may use a ledger file at a time.
 */
export interface PrLedger {
  get(issueKey: string): PrRecord | null;
  /** Saves the reservation, or throws when the key was ever reserved before. */
  reserve(issueKey: string): Promise<PrRecord>;
  /** Saves the URL of a reserved PR. A recorded URL can be repeated but not changed. */
  recordUrl(issueKey: string, prUrl: string): Promise<void>;
  /**
   * Reservations without a URL. After a restart, look each one up by its branch: the PR
   * may exist. Only when it does not may it be created, under the same reservation.
   */
  unresolved(): readonly PrRecord[];
  /** Every reservation ever made, oldest first. */
  all(): readonly PrRecord[];
}

export function prBranch(issueKey: string): string {
  return `night-shift/${issueKey}`;
}

/** Opens the ledger. Keep filePath outside the dated run folder, or each night forgets. */
export async function openPrLedger(filePath: string): Promise<PrLedger> {
  await mkdir(path.dirname(filePath), { recursive: true });

  let records = parseRecords(await readJsonIfPresent(filePath));
  const serialize = createSerializer();

  const find = (issueKey: string): PrRecord | null =>
    records.find((r) => r.issueKey === issueKey) ?? null;

  const save = async (next: readonly PrRecord[]): Promise<void> => {
    await writeJsonAtomic(filePath, next);
    records = next;
  };

  return {
    get: find,

    reserve: (issueKey) =>
      serialize(async () => {
        if (issueKey === "") throw new Error("A PR reservation needs an issue key");
        if (find(issueKey) !== null) throw new Error(`PR already reserved for key: ${issueKey}`);

        const record: PrRecord = Object.freeze({
          issueKey,
          branch: prBranch(issueKey),
          prUrl: null
        });
        await save([...records, record]);
        return record;
      }),

    recordUrl: (issueKey, prUrl) =>
      serialize(async () => {
        const record = find(issueKey);
        assertUrlAllowed(record, issueKey, prUrl);
        if (record.prUrl === prUrl) return;

        const updated = Object.freeze({ ...record, prUrl });
        await save(records.map((r) => (r === record ? updated : r)));
      }),

    unresolved: () => records.filter((r) => r.prUrl === null),
    all: () => records
  };
}

function assertUrlAllowed(
  record: PrRecord | null,
  issueKey: string,
  prUrl: string
): asserts record is PrRecord {
  if (record === null) {
    throw new Error(`PR was not reserved for key: ${issueKey}`);
  }
  if (prUrl === "") {
    throw new Error("PR URL must not be empty");
  }
  if (record.prUrl !== null && record.prUrl !== prUrl) {
    throw new Error(`PR already exists for key: ${issueKey}`);
  }
}

/** A damaged ledger throws: reading it as empty would allow a second PR. */
function parseRecords(value: unknown): readonly PrRecord[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("Invalid PR ledger");

  const records = value.map(parseRecord);
  assertUniqueKeys(records);
  return records;
}

function parseRecord(value: unknown): PrRecord {
  if (!isRecord(value)) throw new Error("Invalid PR ledger record");

  const { issueKey, branch, prUrl } = value;
  if (typeof issueKey !== "string" || issueKey === "" || typeof branch !== "string") {
    throw new Error("Invalid PR ledger record");
  }
  if (prUrl !== null && (typeof prUrl !== "string" || prUrl === "")) {
    throw new Error(`Invalid PR ledger record: ${issueKey}`);
  }
  return Object.freeze({ issueKey, branch, prUrl });
}
