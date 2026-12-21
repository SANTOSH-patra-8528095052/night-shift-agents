import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { openEventLog } from "../core/eventLog.js";
import { buildReport, type NightReport } from "./model.js";
import { renderPlain } from "./plain.js";
import { renderSitcom, episodeTitle } from "./sitcom.js";
import { writeVoicemail, type Synthesizer, type VoiceConfig } from "./voicemail.js";

const plainStyle = `
body{font:16px/1.5 system-ui,sans-serif;max-width:56rem;margin:2rem auto;padding:0 1rem;background:#f8fafc;color:#1e293b}
a{color:#1d4ed8}.entry{border:1px solid #cbd5e1;border-radius:6px;padding:0 1rem;margin:.75rem 0;background:#fff}
.facts{font-family:ui-monospace,monospace;font-size:.85rem;color:#64748b}pre{overflow:auto;font-size:.75rem}
#sitcom:checked~#plainView,#plain:checked~#sitcomView{display:none}label{cursor:pointer;margin-right:1rem;font-weight:bold}
#sitcomView{background:#f3e9d2;color:#2b2b2b;padding:1rem;border-radius:8px}#sitcomView .entry{background:#fbf5e6}#sitcomView a{color:#1d4ed8}.boss{border:6px solid;border-image:repeating-linear-gradient(45deg,#b8860b 0 8px,#2b2b2b 8px 16px) 6;padding:.5rem}
.strip{display:flex;flex-wrap:wrap;gap:1rem;font-weight:bold}
#sitcomView .entry{border-left:6px solid #008080}#sitcomView .entry.ready,#sitcomView .entry.confirmed{border-left-color:#556b2f}
#sitcomView .entry.refused{border-left-color:#b8860b}#sitcomView .entry.quarantined{border:3px dashed #800000}
.comic{display:flex;gap:.5rem}.panel{margin:0;flex:1}.panel svg{width:100%}.interlude{background:#800000;color:#fff;padding:.5rem;margin:.5rem 0}
@media(prefers-color-scheme:dark){body{background:#0f172a;color:#e2e8f0}.entry{background:#1e293b;border-color:#334155}a{color:#93c5fd}}
`;

export function page(report: NightReport, hasAudio = false): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Night Shift ${report.runId}</title><style>${plainStyle}</style></head>
<body><input type="radio" name="mode" id="plain" checked hidden><input type="radio" name="mode" id="sitcom" hidden>
<p><label for="plain">Plain</label><label for="sitcom">Sitcom</label> <span class="facts">${report.runId} · ${episodeTitle(report)}</span></p>
<div id="plainView">${renderPlain(report)}</div><div id="sitcomView">${renderSitcom(report, hasAudio)}</div></body></html>
`;
}

/** The narrator: reads only the event log of one run and writes the report beside it. */
export async function writeReport(runDir: string, voice?: VoiceConfig, synth?: Synthesizer): Promise<string> {
  const { events, skippedLines } = await openEventLog(runDir).read();
  if (events.length === 0) throw new Error(`No events in ${runDir}`);
  const file = path.join(runDir, "report.html");
  const report = buildReport(path.basename(runDir), events, skippedLines);
  if (voice !== undefined) await writeVoicemail(runDir, report, voice, synth);
  // The player appears whenever the run has audio, including audio from an earlier render.
  await writeFile(file, page(report, existsSync(path.join(runDir, "report.mp3"))), "utf8");
  return file;
}
