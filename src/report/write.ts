import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { openEventLog } from "../core/eventLog.js";
import { buildReport, type NightReport } from "./model.js";
import { renderPlain } from "./plain.js";
import { renderSitcom } from "./sitcom.js";
import { style } from "./style.js";
import { writeVoicemail, type Synthesizer, type VoiceConfig } from "./voicemail.js";

/** The page's only script: the big button plays or pauses the voicemail. */
const playScript = `<script type="module">
const audio = document.querySelector(".player audio");
document.querySelector(".play").addEventListener("click", () => audio.paused ? audio.play() : audio.pause());
</script>`;

export function page(report: NightReport, hasAudio = false): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Night Shift ${report.runId}</title><style>${style}</style></head>
<body><input type="radio" name="mode" id="plain" checked hidden><input type="radio" name="mode" id="sitcom" hidden>
<input type="radio" name="theme" id="theme-auto" checked hidden><input type="radio" name="theme" id="theme-light" hidden><input type="radio" name="theme" id="theme-dark" hidden>
<div class="controls"><div class="toggle"><label for="theme-auto">Auto</label><label for="theme-light">Light</label><label for="theme-dark">Dark</label></div>
<div class="toggle"><label for="plain">Plain</label><label for="sitcom">Adventure</label></div></div>
<div id="plainView">${renderPlain(report)}</div><div id="sitcomView">${renderSitcom(report, hasAudio)}</div>${hasAudio ? playScript : ""}</body></html>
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
