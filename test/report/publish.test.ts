import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { isReachable, liveUrl, publishLatest, shareLive } from "../../src/report/publish.js";
import type { CommandRequest, CommandResult } from "../../src/worker/process.js";
import { removeTempFolders, tempFolder } from "../worker/support.js";

afterEach(removeTempFolders, 60_000);

const reply = (status: CommandResult["status"], stdout = ""): Promise<CommandResult> =>
  Promise.resolve({ status, exitCode: 0, stdout, stderr: "", truncated: false });

describe("the live report", () => {
  it("checks the address answers, trying again, and gives up", async () => {
    let calls = 0;
    const late = (): Promise<{ ok: boolean }> => { calls += 1; return calls < 2 ? Promise.resolve({ ok: false }) : Promise.resolve({ ok: true }); };
    expect(await isReachable("u", late, 3, 1)).toBe(true);
    expect(calls).toBe(2);
    expect(await isReachable("u", () => Promise.reject(new Error("x")), 2, 1)).toBe(false);
  });

  it("shares the address only when it opens", async () => {
    const dir = await tempFolder();
    await writeFile(path.join(dir, "report.html"), "x");
    const said: string[] = [];
    const say = (text: string): void => { said.push(text); };
    const fine = (): Promise<CommandResult> => reply("ok", "s");
    expect(await shareLive("gh", undefined, dir, say, fine)).toBeUndefined();
    expect(await shareLive("gh", "O/r", dir, say, fine, () => Promise.resolve(true))).toBe("https://o.github.io/r/");
    expect(await shareLive("gh", "O/r", dir, say, fine, () => Promise.resolve(false))).toBeUndefined();
    expect(await shareLive("gh", "O/r", dir, say, () => reply("non_zero"), () => Promise.resolve(true))).toBeUndefined();
    expect(said).toEqual([
      "Live report: https://o.github.io/r/",
      "Live report not shared: the page does not open yet (is GitHub Pages enabled?)",
      "Live report not shared: could not read main"
    ]);
  });

  it("has one constant address", () => {
    expect(liveUrl("Own/repo")).toBe("https://own.github.io/repo/");
  });

});

describe("publishing the live report", () => {
  it("creates the branch, replaces the page and audio, and turns Pages on", async () => {
    const dir = await tempFolder();
    await writeFile(path.join(dir, "report.html"), "<h1>x</h1>");
    const calls: CommandRequest[] = [];
    const run = (request: CommandRequest): Promise<CommandResult> => {
      calls.push(request);
      const url = request.args.find((arg) => arg.startsWith("repos/")) ?? "";
      if (url.endsWith("/branches/gh-pages")) return reply("non_zero");
      if (url.endsWith("heads/main")) return reply("ok", "abc\n");
      if (url.includes("contents/index.html?ref")) return reply("ok", "oldsha\n");
      return reply("ok");
    };
    expect(await publishLatest("gh", "O/r", dir, run)).toEqual({ ok: true, url: "https://o.github.io/r/" });
    const bodies = calls.map((call) => call.input).filter((input) => input !== undefined).map((input) => JSON.parse(input) as Record<string, unknown>);
    expect(bodies[0]).toEqual({ ref: "refs/heads/gh-pages", sha: "abc" });
    expect(bodies[1]).toMatchObject({ branch: "gh-pages", sha: "oldsha", content: Buffer.from("<h1>x</h1>").toString("base64") });
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toEqual({ source: { branch: "gh-pages", path: "/" } });
  });

  it("says why it could not publish", async () => {
    const dir = await tempFolder();
    await writeFile(path.join(dir, "report.html"), "x");
    const failing = (needle: string) => (request: CommandRequest): Promise<CommandResult> =>
      reply(request.args.some((arg) => arg.includes(needle)) || needle === "*" ? "non_zero" : "ok", "s");
    expect(await publishLatest("gh", "O/r", dir, failing("*"))).toEqual({ ok: false, reason: "could not read main" });
    const noBranch = (request: CommandRequest): Promise<CommandResult> =>
      reply(request.args.some((arg) => arg.endsWith("gh-pages") && !arg.includes("refs")) || request.args.includes("POST") ? "non_zero" : "ok", "s");
    expect(await publishLatest("gh", "O/r", dir, noBranch)).toEqual({ ok: false, reason: "could not create gh-pages" });
    expect(await publishLatest("gh", "O/r", dir, failing("contents/index.html\""))).toMatchObject({ ok: true });
    const noWrite = (request: CommandRequest): Promise<CommandResult> => reply(request.args.includes("PUT") ? "non_zero" : "ok", "s");
    expect(await publishLatest("gh", "O/r", dir, noWrite)).toEqual({ ok: false, reason: "could not write index.html" });
  });
});
