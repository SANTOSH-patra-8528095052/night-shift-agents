import { readFile } from "node:fs/promises";

import { withOutcome, type NightReport, type Outcome } from "./model.js";

export type Post = (url: string, form: FormData) => Promise<{ ok: boolean; status: number }>;

const realPost: Post = async (url, form) => {
  const response = await fetch(url, { method: "POST", body: form });
  return { ok: response.ok, status: response.status };
};

export function headline(report: NightReport, pageUrl: string, live?: string): string {
  const n = (...o: Outcome[]): number => withOutcome(report, ...o).length;
  const early = report.stopped ? " (stopped before finishing)" : "";
  return `Night Shift ${report.runId}${early}: ${String(n("ready", "confirmed"))} fixed, ${String(n("refused"))} refused, ` +
    `${String(n("quarantined"))} doghoused, ${String(n("deferred"))} deferred.\n` +
    `Report (opens on the PC that ran it, with npm run ui): ${pageUrl}` +
    (live === undefined ? "" : `\nLive report (always the latest run): ${live}`);
}

/** Sends the tally, and the audio when there is one. The URL comes from the caller, never from a file. */
export async function notifyDiscord(
  webhookUrl: string | undefined,
  report: NightReport,
  pageUrl: string,
  audioPath: string | null,
  post: Post = realPost,
  live?: string
): Promise<"sent" | "not_configured" | "failed"> {
  if (webhookUrl === undefined || webhookUrl === "") return "not_configured";
  const form = new FormData();
  form.set("content", headline(report, pageUrl, live));
  if (audioPath !== null) form.set("files[0]", new Blob([await readFile(audioPath)], { type: "audio/mpeg" }), "report.mp3");
  try {
    return (await post(webhookUrl, form)).ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
