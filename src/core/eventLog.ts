import path from "node:path";
import { mkdirSync } from "node:fs";
import { open, readFile, type FileHandle } from "node:fs/promises";

import { formatStepId, parseStepId, validateEvent, type AgentEvent } from "./events.js";
import { createSerializer } from "./jobStore.js";

/** One process may write to a log at a time; within it, calls may overlap. */
export interface EventLog {
  /** Adds one line. Throws when the event is invalid or its step id is already logged. */
  append(event: AgentEvent): Promise<void>;
  read(): Promise<{ events: AgentEvent[]; skippedLines: number }>;
  /** A step id never used in this log, also after a restart. */
  nextStepId(): Promise<string>;
}

interface StepIds {
  /** Step ids of complete events. */
  readonly logged: Set<string>;
  /** Highest number used or handed out, counting torn lines. */
  highest: number;
}

export function openEventLog(dir: string): EventLog {
  mkdirSync(dir, { recursive: true });

  const filePath = path.join(dir, "events.jsonl");
  const serialize = createSerializer();
  let stepIds: StepIds | undefined;

  // Only called from serialized tasks, so the file is read once.
  const loadStepIds = async (): Promise<StepIds> => {
    stepIds ??= await readStepIds(filePath);
    return stepIds;
  };

  return {
    append: (event) =>
      serialize(async () => {
        const { stepId } = validateEvent(event);
        const ids = await loadStepIds();
        if (ids.logged.has(stepId)) {
          throw new Error(`Step id is already in the event log: ${stepId}`);
        }
        await appendLine(filePath, JSON.stringify(event));
        ids.logged.add(stepId);
        ids.highest = Math.max(ids.highest, parseStepId(stepId) ?? 0);
      }),
    read: async () => parseEvents(await readText(filePath)),
    nextStepId: () =>
      serialize(async () => {
        const ids = await loadStepIds();
        ids.highest += 1;
        return formatStepId(ids.highest);
      })
  };
}

async function readStepIds(filePath: string): Promise<StepIds> {
  const text = await readText(filePath);
  const logged = new Set(parseEvents(text).events.map((e) => e.stepId));

  let highest = 0;
  for (const [, stepId] of text.matchAll(/"stepId":"(S-\d+)"/g)) {
    highest = Math.max(highest, parseStepId(stepId ?? "") ?? 0);
  }
  return { logged, highest };
}

async function appendLine(filePath: string, line: string): Promise<void> {
  const handle = await open(filePath, "a+");
  try {
    // A crash can leave the last line unfinished. Close it so this one stands alone.
    const prefix = (await endsMidLine(handle)) ? "\n" : "";
    await handle.appendFile(`${prefix}${line}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function endsMidLine(handle: FileHandle): Promise<boolean> {
  const { size } = await handle.stat();
  if (size === 0) return false;

  const { buffer } = await handle.read(Buffer.alloc(1), 0, 1, size - 1);
  return buffer.toString("latin1") !== "\n";
}

function isErrno(value: unknown): value is { code: string } {
  if (value === null || typeof value !== "object") return false;
  if (!("code" in value)) return false;

  const code = value.code;
  return typeof code === "string";
}

async function readText(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (err) {
    if (isErrno(err) && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      return "";
    }
    throw err;
  }
}

function parseEvents(text: string): { events: AgentEvent[]; skippedLines: number } {
  const events: AgentEvent[] = [];
  let skippedLines = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") continue;

    try {
      const parsed: unknown = JSON.parse(line);
      events.push(validateEvent(parsed));
    } catch {
      skippedLines++;
    }
  }

  return { events, skippedLines };
}
