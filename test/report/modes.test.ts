import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Modes } from "../../src/core/budget.js";
import { project } from "../../src/core/projection.js";
import { exampleJobs } from "../../src/report/modes.js";
import { createRunner } from "../../src/ui/runner.js";
import { createUiServer } from "../../src/ui/server.js";

const modes: Modes = {
  thrifty: { capUsd: 1, strikes: 1, propose: false, models: { AUTO: "small", PROPOSE: "small" }, maxFileTokens: 3000 },
  balanced: { capUsd: 2, strikes: 2, propose: true, models: { AUTO: "small", PROPOSE: "big" }, maxFileTokens: 12000 },
  overdrive: { capUsd: 10, strikes: 3, propose: true, models: { AUTO: "big", PROPOSE: "big" }, maxFileTokens: 40000 }
};
const rates = { small: { baseUsd: 0.1, perThousandFileTokensUsd: 0 }, big: { baseUsd: 0.9, perThousandFileTokensUsd: 0 } };

describe("cost projection", () => {
  it("defers PROPOSE and large files in thrifty", () => {
    expect(project(exampleJobs(2, 3, 1000), "thrifty", modes, rates)).toMatchObject({ attempted: 2, deferred: 3 });
    expect(project(exampleJobs(2, 0, 5000), "thrifty", modes, rates)).toMatchObject({ attempted: 0, costUsd: 0 });
  });

  it("stays under the cap, downshifts at 80% and then drops PROPOSE", () => {
    const result = project(exampleJobs(0, 4, 1000), "balanced", modes, rates);
    expect(result).toMatchObject({ attempted: 2, deferred: 2, downshifted: true, worstUsd: 2 });
    expect(result.costUsd).toBeCloseTo(1.8);
  });

  it("refuses a model with no rate", () => {
    expect(() => project(exampleJobs(1, 0, 10), "balanced", modes, {})).toThrow("No rate");
  });
});

const started: string[] = [];
let stopped = 0;
const server = createUiServer({
  modes,
  rates,
  runner: {
    running: () => started.length > 0,
    start: (mode, hours) => started.push(`${mode} ${String(hours)}`) === 1,
    stop: () => { stopped += 1; },
    output: () => "<out>"
  },
  openScenario: () => Promise.reject(new Error("<offline>")),
  recent: () => Promise.resolve("S-01 started")
});

describe("the control page", () => {
  let base = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(() => { server.close(); });

  const post = (path: string, fields: Record<string, string>): Promise<Response> =>
    fetch(`${base}${path}`, { method: "POST", body: new URLSearchParams(fields), redirect: "manual" });

  it("prices every mode, says why real issues are missing, and shows the log escaped", async () => {
    const html = await (await fetch(`${base}/?auto=3&propose=1&tokens=10`)).text();
    for (const mode of ["thrifty", "balanced", "overdrive"]) expect(html).toContain(`npm run night -- --mode ${mode}`);
    expect(html).toContain("&lt;offline&gt;");
    expect(html).toContain("3 AUTO and 1 PROPOSE");
    expect(html).toContain("npm run night -- --mode thrifty --hours 6 --every 30");
    expect(await (await fetch(`${base}/status`)).text()).toContain("&lt;out&gt;\nS-01 started");
    expect((await fetch(`${base}/nothing`)).status).toBe(404);
  });

  it("acts only with the page's token, a known mode and this computer's address", async () => {
    const token = /name="token" value="([0-9a-f]+)"/.exec(await (await fetch(base)).text())?.[1] ?? "";
    expect((await post("/start", { token: "wrong", mode: "balanced", hours: "0" })).status).toBe(403);
    expect((await post("/start", { token, mode: "turbo", hours: "0" })).status).toBe(400);
    expect((await post("/start", { token, mode: "balanced", hours: "99" })).status).toBe(400);
    const foreign = await new Promise<number>((resolve) => {
      request(base, { headers: { host: "evil.test" } }, (response) => { resolve(response.statusCode ?? 0); response.resume(); }).end();
    });
    expect(foreign).toBe(403);
    expect(started).toEqual([]);
    expect((await post("/start", { token, mode: "thrifty", hours: "6" })).status).toBe(303);
    expect((await post("/start", { token, mode: "thrifty", hours: "0" })).status).toBe(409);
    expect(started[0]).toBe("thrifty 6");
    expect((await post("/stop", { token })).status).toBe(303);
    expect(stopped).toBe(1);
  });
});

describe("the runner", () => {
  const until = async (done: () => boolean): Promise<void> => {
    while (!done()) await new Promise((resolve) => setTimeout(resolve, 20));
  };

  it("runs one command at a time, keeps its output and can stop it", async () => {
    const runner = createRunner((mode) => [process.execPath, "-e", `console.log("${mode}"); setInterval(() => {}, 1000)`], process.cwd());
    expect(runner.start("thrifty", 0)).toBe(true);
    expect(runner.start("thrifty", 0)).toBe(false);
    await until(() => runner.output().includes("thrifty"));
    runner.stop();
    await until(() => !runner.running());
    expect(runner.output()).toContain("Ended with exit code");
  }, 30_000);
});
