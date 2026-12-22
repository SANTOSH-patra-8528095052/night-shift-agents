import { readFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { AgentEvent } from "../../src/core/events.js";
import { headline, notifyDiscord } from "../../src/report/discord.js";
import { buildReport } from "../../src/report/model.js";
import { episodeTitle, panelSet, renderSitcom } from "../../src/report/sitcom.js";
import { createPiper, voicemailScript, writeVoicemail } from "../../src/report/voicemail.js";
import type { CommandRequest, CommandResult } from "../../src/worker/process.js";
import { page } from "../../src/report/write.js";
import { removeTempFolders, tempFolder } from "../worker/support.js";

afterEach(removeTempFolders, 60_000);

let n = 0;
function ev(fields: Partial<AgentEvent>): AgentEvent {
  n += 1;
  return { stepId: `S-${String(n).padStart(2, "0")}`, ts: "2026-01-02T01:00:00.000Z", agent: "worker", action: "x", result: "ok",
    issueKey: null, ruleId: null, gateVerdict: "not_run", commitSha: null, prUrl: null, tokens: null, costUsd: null, change: null, ...fields };
}
const good = [
  ev({ action: "mark ready", issueKey: "A", ruleId: "r:1", change: "PR ready" }),
  ev({ action: "triage issue", result: "refused", issueKey: "B", ruleId: "r:2", change: "REFUSE a.ts" })
];
const bad = [ev({ action: "quarantine job", result: "failed", issueKey: "C", ruleId: "r:3", change: "failed twice" })];

describe("sitcom report", () => {
  it("derives the title from the log", () => {
    expect(episodeTitle(buildReport("r", good, 0))).toBe("The One Where the Tests Finally Pass");
    expect(episodeTitle(buildReport("r", bad, 0))).toBe("The One With the 1 Doghoused");
    expect(episodeTitle(buildReport("r", [], 0))).toBe("The One Where Nothing Happened");
    expect(panelSet(buildReport("r", good, 0))).toBe("clean");
  });

  it("covers every issue with its step id and gives refused rows no commit link", () => {
    const report = buildReport("r", [...good, ...bad], 0);
    const html = renderSitcom(report);
    for (const entry of report.entries) expect(html).toContain(entry.stepId);
    expect(html).toContain("DOGHOUSED");
    expect(html).not.toContain("/commits/");
    expect(page(report)).toContain('id="sitcom"');
  });

  it("names the file from the log, and leaves FILE out when no step names one", () => {
    const report = buildReport("r", [
      ev({ action: "triage issue", result: "refused", issueKey: "D", ruleId: "r:4", change: "REFUSE src/app.ts:11 r:4 | no" }),
      ev({ action: "confirm fix", issueKey: "E", ruleId: "r:5", change: "Confirmed: the fix to server.ts from run x is merged" }),
      ...bad
    ], 0);
    expect(report.entries.map((entry) => entry.file)).toEqual(["src/app.ts", "server.ts", null]);
    const html = renderSitcom(report);
    expect(html).toContain("[FILE: src/app.ts • RULE: r:4");
    expect(html).toContain("[RULE: r:3");
    const late = ev({ action: "mark ready", issueKey: "A", stepId: "S-101" });
    const early = ev({ action: "mark ready", issueKey: "B", stepId: "S-99" });
    const timeline = renderSitcom(buildReport("r", [late, early], 0)).split("Full timeline")[1] ?? "";
    expect(timeline.indexOf("S-99")).toBeLessThan(timeline.indexOf("S-101"));
  });
});

describe("handover", () => {
  it("lists a PR waiting for a person once, under Get the Boss, and offers audio only when there is some", () => {
    const report = buildReport("r", [
      ev({ action: "triage issue", issueKey: "P", ruleId: "r:6", change: "PROPOSE a.ts r:6 | logic" }),
      ev({ action: "mark ready", issueKey: "P", prUrl: "https://g.test/pull/1" })
    ], 0);
    const html = renderSitcom(report);
    expect(html).toContain("What I Fixed (0)");
    expect(html).toContain("Your Problem Now (1)");
    expect(html).toContain("GET THE BOSS");
    expect(html).not.toContain("<audio");
    expect(page(report, true)).toContain('src="report.mp3"');
    expect(renderSitcom(buildReport("r", good, 0))).not.toContain("GET THE BOSS");
  });
});

describe("status strip", () => {
  it("counts verdicts and shows the fund only when the log reports money", () => {
    const finished = ev({ action: "finish run", change: "Finished: 1 PRs, $0.05 of $5.00 spent" });
    const html = renderSitcom(buildReport("r", [...good, ...bad, finished], 0));
    expect(html).toContain("<span>Fixed 1</span><span>Refused 1</span><span>Doghoused 1</span>");
    expect(html).toContain('<meter min="0" max="5.00" value="0.05">');
    expect(renderSitcom(buildReport("r", good, 0))).not.toContain("<meter");
  });
});

describe("adventure layout", () => {
  it("picks the middle panel from the log and never gives a refusal a PR or approve button", () => {
    const at = (change: string, action: string): AgentEvent => ev({ action, change, ts: "2026-01-02T04:12:00.000Z" });
    expect(renderSitcom(buildReport("r", good.slice(0, 1), 0))).toContain("NOTHING BROKE");
    expect(renderSitcom(buildReport("r", bad, 0))).toContain("1 DOGHOUSED");
    expect(renderSitcom(buildReport("r", [...good, at("back", "resume run")], 0))).toContain("04:12 UTC // THE REPLACEMENT HAS CLOCKED IN");
    const refused = renderSitcom(buildReport("r", good.slice(1), 0));
    expect(refused).toContain("1 REFUSED");
    expect(refused).toContain("View the crime scene");
    expect(refused).not.toContain("APPROVE</a>");
    const shifted = renderSitcom(buildReport("r", [...bad, at("Downshifted to thrifty", "downshift mode")], 0));
    expect(shifted).toContain("Downshifted to thrifty · 04:12 UTC");
    expect(shifted).toContain("SNOOZE");
  });

  it("dates the plain report from the log and totals only reported costs", () => {
    const html = page(buildReport("r", [
      ev({ action: "start run", change: "Started", ts: "2026-12-17T07:00:00.000Z" }),
      ev({ action: "run tirion", issueKey: "F", ruleId: "r:7", costUsd: 0.25 }),
      ev({ action: "mark ready", issueKey: "F", prUrl: "https://g.test/pull/2" })
    ], 0));
    expect(html).toContain("Thursday, December 17, 2026 • 07:00 UTC");
    expect(html).toContain("Reported cost: $0.250");
    expect(html).toContain("No cost reported");
  });
});

describe("a stopped run", () => {
  it("says it has not finished, until the log has a finish", () => {
    const started = ev({ action: "start run", change: "Started, $0.00 of $5.00 spent" });
    const stopped = buildReport("r", [started, ...good], 0);
    expect(stopped.stopped).toBe(true);
    expect(stopped.wallet).toContain("has not finished");
    expect(renderSitcom(stopped)).not.toContain("<meter");
    expect(buildReport("r", [started, ev({ action: "finish run", change: "Done" })], 0).stopped).toBe(false);
  });

  it("adds the live link to the Discord headline when given", () => {
    const report = buildReport("r", good, 0);
    expect(headline(report, "p", "https://live/")).toMatch(/: p\nLive report \(always the latest run\): https:\/\/live\/$/);
  });

  it("marks the Discord headline as stopped before finishing and still gives the tally", () => {
    const report = buildReport("r", [ev({ action: "start run", change: "Started" }), ...good], 0);
    expect(headline(report, "p")).toBe(
      "Night Shift r (stopped before finishing): 1 fixed, 1 refused, 0 doghoused, 0 deferred.\n" +
        "Report (opens on the PC that ran it, with npm run ui): p"
    );
  });
});

describe("voicemail and discord", () => {
  it("writes a script from the report and survives a missing synthesizer", async () => {
    const dir = await tempFolder();
    const report = buildReport("r", good, 0);
    expect(voicemailScript(report)).toContain("step");
    const failing = (): Promise<void> => Promise.reject(new Error("no piper"));
    expect(await writeVoicemail(dir, report, { model: "m", lengthScale: 0.95, noiseW: 0.8 }, failing)).toBeNull();
    expect(await readFile(path.join(dir, "script.txt"), "utf8")).toContain("Can I go home now?");
  });

  it("runs Piper then ffmpeg, with the voice from PIPER_VOICE_DIR, and fails when either fails", async () => {
    const dir = await tempFolder();
    const voice = { model: "v", lengthScale: 0.95, noiseW: 0.8 };
    const out = path.join(dir, "report.mp3");
    const calls: CommandRequest[] = [];
    const runner = (failing: string) => (request: CommandRequest): Promise<CommandResult> => {
      calls.push(request);
      const status = request.executable === failing ? "non_zero" : "ok";
      return Promise.resolve({ status, exitCode: 0, stdout: "", stderr: "", truncated: false });
    };
    await createPiper(runner(""), { PIPER_VOICE_DIR: dir })("hello", voice, out);
    expect(calls.map((call) => call.executable)).toEqual(["piper", "ffmpeg"]);
    expect(calls[0]?.args).toContain(path.join(dir, "v.onnx"));
    expect(calls[0]?.input).toBe("hello");
    expect(calls[1]?.args.at(-1)).toBe(out);
    await expect(createPiper(runner("ffmpeg"), {})("hello", voice, out)).rejects.toThrow("ffmpeg non_zero");
    expect(calls[2]?.args).toContain("v");
  });

  it("posts the tally, reports a missing webhook, and a failed post", async () => {
    const report = buildReport("r", good, 0);
    const sent: FormData[] = [];
    const ok = (_u: string, form: FormData): Promise<{ ok: boolean; status: number }> => { sent.push(form); return Promise.resolve({ ok: true, status: 204 }); };
    expect(await notifyDiscord(undefined, report, "p", null, ok)).toBe("not_configured");
    expect(await notifyDiscord("https://d.test/h", report, "p", null, ok)).toBe("sent");
    expect(sent[0]?.get("content")).toContain("1 fixed, 1 refused");
    const boom = (): Promise<{ ok: boolean; status: number }> => Promise.reject(new Error("x"));
    expect(await notifyDiscord("https://d.test/h", report, "p", null, boom)).toBe("failed");
  });
});
