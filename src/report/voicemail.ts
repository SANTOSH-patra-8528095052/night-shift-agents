import { rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { runCommand, type CommandRunner, type Environment } from "../worker/process.js";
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
    `${String(done.length)} ${done.length === 1 ? "fix is" : "fixes are"} waiting for a human${done[0] ? `, starting at ${spoken(done[0].stepId)}` : ""}.`,
    `${String(refused.length)} refused, with reasons${refused[0] ? `, see ${spoken(refused[0].stepId)}` : ""}.`,
    dog.length > 0 ? `${String(dog.length)} doghoused. Somebody's getting a performance review.` : "Nobody got doghoused.",
    `${String(withOutcome(report, "deferred").length)} deferred to tomorrow.`,
    report.reportedCostUsd > 0 ? `Tirion reported ${report.reportedCostUsd.toFixed(2)} dollars.` : "No cost was reported.",
    "Can I go home now?"
  ];
  return parts.join(" ... ");
}

export type Synthesizer = (text: string, voice: VoiceConfig, outFile: string) => Promise<void>;

/**
 * Piper writes WAV only, so ffmpeg turns it into the MP3. PIPER_VOICE_DIR says where the voice
 * was downloaded; without it Piper looks in the run folder.
 */
export function createPiper(run: CommandRunner = runCommand, env: Environment = process.env): Synthesizer {
  return async (text, voice, outFile) => {
    const cwd = path.dirname(outFile);
    const wav = outFile.replace(/\.mp3$/, ".wav");
    const voiceDir = env.PIPER_VOICE_DIR;
    const model = voiceDir ? path.resolve(voiceDir, `${voice.model}.onnx`) : voice.model;
    const step = async (executable: string, args: readonly string[], input?: string): Promise<void> => {
      const result = await run({ executable, args, cwd, timeoutMs: 120_000, ...(input === undefined ? {} : { input }) });
      if (result.status !== "ok") throw new Error(`${executable} ${result.status}`);
    };
    try {
      await step("piper", ["--model", model, "--length-scale", String(voice.lengthScale), "--noise-w", String(voice.noiseW), "--output_file", wav], text);
      await step("ffmpeg", ["-y", "-loglevel", "error", "-i", wav, outFile]);
    } finally {
      await rm(wav, { force: true });
    }
  };
}

export const piper: Synthesizer = createPiper();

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
