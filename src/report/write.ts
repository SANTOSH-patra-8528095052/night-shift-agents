import { writeFile } from "node:fs/promises";
import path from "node:path";

import { openEventLog } from "../core/eventLog.js";
import { buildReport, type NightReport } from "./model.js";
import { renderPlain } from "./plain.js";

const plainStyle = `
body{font:16px/1.5 system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem;background:#f8fafc;color:#1e293b}
a{color:#1d4ed8}.entry{border:1px solid #cbd5e1;border-radius:6px;padding:0 1rem;margin:.75rem 0;background:#fff}
.facts{font-family:ui-monospace,monospace;font-size:.85rem;color:#64748b}pre{overflow:auto;font-size:.75rem}
@media(prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.entry{background:#1e293b;border-color:#334155}a{color:#93c5fd}}
`;

export function page(report: NightReport): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Night Shift ${report.runId}</title><style>${plainStyle}</style></head>
<body>${renderPlain(report)}</body></html>
`;
}

/** The narrator: reads only the event log of one run and writes the report beside it. */
export async function writeReport(runDir: string): Promise<string> {
  const { events, skippedLines } = await openEventLog(runDir).read();
  if (events.length === 0) throw new Error(`No events in ${runDir}`);
  const file = path.join(runDir, "report.html");
  await writeFile(file, page(buildReport(path.basename(runDir), events, skippedLines)), "utf8");
  return file;
}
