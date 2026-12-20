import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { withOutcome, type NightReport } from "./model.js";

export interface VoiceConfig {
  readonly model: string;
  readonly lengthScale: number;
  readonly noiseW: number;
}

/** Spoken step ids keep the audio auditable. Only numbers from the report are used. */
export function voicemailScript(report: NightReport): string {
  const spoken = (id: string): string => `step ${String(Number(id.slice(2)))}`;
  const done = withOutcome(report, "ready", "confirmed");
  const refused = withOutcome(report, "refused");
  const dog = withOutcome(report, "quarantined");
  const parts = [
    "Hi. It's me. I'm back. Unfortunately.",
    `${String(done.length)} fixes are waiting for a human${done[0] ? `, starting at ${spoken(done[0].stepId)}` : ""}.`,
    `${String(refused.length)} refused, with reasons${refused[0] ? `, see ${spoken(refused[0].stepId)}` : ""}.`,
    dog.length > 0 ? `${String(dog.length)} doghoused. Somebody's getting a performance review.` : "Nobody got doghoused.",
    `${String(withOutcome(report, "deferred").length)} deferred to tomorrow.`,
    report.reportedCostUsd > 0 ? `Tirion reported ${report.reportedCostUsd.toFixed(2)} dollars.` : "No cost was reported.",
    "Can I go home now?"
  ];
  return parts.join(" ... ");
}

export type Synthesizer = (text: string, voice: VoiceConfig, outFile: string) => Promise<void>;

export const piper: Synthesizer = (text, voice, outFile) =>
  new Promise((resolve, reject) => {
    const args = ["--model", voice.model, "--length-scale", String(voice.lengthScale), "--noise-w", String(voice.noiseW), "--output_file", outFile];
    const child = spawn("piper", args, { stdio: ["pipe", "ignore", "ignore"] });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`piper exited with ${String(code)}`));
    });
    child.stdin.end(text);
  });

/** Writes script.txt always; the audio only when a synthesizer works. Returns the audio path or null. */
export async function writeVoicemail(runDir: string, report: NightReport, voice: VoiceConfig, synth: Synthesizer = piper): Promise<string | null> {
  const script = voicemailScript(report);
  await writeFile(path.join(runDir, "script.txt"), script, "utf8");
  const out = path.join(runDir, "report.mp3");
  try {
    await synth(script, voice, out);
    return out;
  } catch {
    return null;
  }
}
