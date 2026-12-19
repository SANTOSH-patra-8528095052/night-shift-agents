import path from "node:path";
import { mkdirSync } from "node:fs";
import { open, readFile } from "node:fs/promises";

import { validateEvent, type AgentEvent } from "./events.js";

export interface EventLog {
  append(event: AgentEvent): Promise<void>;
  read(): Promise<{ events: AgentEvent[]; skippedLines: number }>;
}

export function openEventLog(dir: string): EventLog {
  mkdirSync(dir, { recursive: true });

  const filePath = path.join(dir, "events.jsonl");

  return {
    append: (event) => appendEvent(filePath, event),
    read: () => readEvents(filePath)
  };
}

async function appendEvent(filePath: string, event: AgentEvent): Promise<void> {
  const validEvent = validateEvent(event);
  const line = JSON.stringify(validEvent) + "\n";

  const handle = await open(filePath, "a");
  try {
    await writeCompleteLine(handle, line);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeCompleteLine(handle: import("node:fs/promises").FileHandle, line: string): Promise<void> {
  const data = Buffer.from(line, "utf8");
  let offset = 0;
  while (offset < data.length) {
    const result = await handle.write(data, offset, data.length - offset);
    const bytesWritten = typeof result === "number" ? result : result.bytesWritten;
    offset += bytesWritten;
  }
}

function isErrno(value: unknown): value is { code: string } {
  if (value === null || typeof value !== "object") return false;
  if (!("code" in value)) return false;

  const code = value.code;
  return typeof code === "string";
}

async function readEvents(
  filePath: string
): Promise<{ events: AgentEvent[]; skippedLines: number }> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (err) {
    if (isErrno(err) && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      return { events: [], skippedLines: 0 };
    }
    throw err;
  }

  const events: AgentEvent[] = [];
  let skippedLines = 0;

  for (const rawLine of text.split("\n")) {
    if (rawLine === "") continue;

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
