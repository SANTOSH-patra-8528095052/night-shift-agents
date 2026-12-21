import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Modes } from "../../src/core/budget.js";
import { project } from "../../src/core/projection.js";
import { exampleJobs } from "../../src/report/modes.js";
import { reportLink } from "../../src/ui/link.js";
import { createRunner } from "../../src/ui/runner.js";
import { createUiServer, type UiOptions } from "../../src/ui/server.js";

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
const runsDir = await mkdtemp(path.join(tmpdir(), "night-ui-"));
await mkdir(path.join(runsDir, "2026-01-02"));
await writeFile(path.join(runsDir, "2026-01-02", "report.html"), "<h1>the report</h1>");
const uiOptions: UiOptions = {
  modes,
  rates,
  runsDir,
  tirion: { provider: "plan", models: [{ id: "big", outputUsdPerMtok: 20 }], withModel: () => ({ modes, rates }) },
  runner: {
    running: () => started.length > 0,
    start: (mode, hours) => started.push(`${mode} ${String(hours)}`) === 1,
    stop: () => { stopped += 1; },
    output: () => "<out>"
  },
  openScenario: () => Promise.reject(new Error("<offline>")),
  latest: () => Promise.resolve({ reportId: "2026-01-02", log: "S-01 started" })
};
const server = createUiServer(uiOptions);
const reports = createUiServer(uiOptions);

describe("the control page", () => {
  let base = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(() => { server.close(); });

  const post = (path: string, fields: Record<string, string>): Promise<Response> =>
    fetch(`${base}${path}`, { method: "POST", body: new URLSearchParams(fields), redirect: "manual" });

  const page = async (route: string): Promise<string> => (await fetch(`${base}${route}`)).text();

  it("prices the chosen night and shows the matching terminal command", async () => {
    expect(await page("/")).toContain("&lt;offline&gt;");
    const own = await page("/?night=custom&mode=thrifty&hours=6&auto=3&propose=1&tokens=10");
    expect(own).toContain("3 AUTO and 1 PROPOSE");
    expect(own).toContain("3 to fix · 1 deferred");
    expect(own).toContain("npm run night -- --mode thrifty --hours 6 --every 30</pre>");
    expect(await page("/?night=busy&mode=nonsense")).toContain("npm run night -- --mode balanced</pre>");
    expect(own).toContain("Models listed by Tirion for plan.");
    expect(own).toContain("big · est. $");
    expect(await page("/")).toContain("big · $20/M output");
    expect(await page("/?night=small&model=big")).toContain("npm run night -- --mode balanced --model big</pre>");
    expect(await page("/?night=small&model=other")).toContain("npm run night -- --mode balanced</pre>");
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

describe("projected cost", () => {
  const priced = createUiServer(uiOptions);
  let base = "";
  const page = async (route: string): Promise<string> => (await fetch(`${base}/?night=custom&auto=3&propose=1&tokens=10&${route}`)).text();

  beforeAll(async () => {
    await new Promise<void>((resolve) => priced.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${String((priced.address() as AddressInfo).port)}`;
  });
  afterAll(() => { priced.close(); });

  it("shows every mode together, and what a longer run may spend", async () => {
    const once = await page("mode=thrifty");
    expect(once).toContain("<b>Thrifty (token saver) $0.30</b> · Balanced $1.20 · Overdrive $3.60");
    expect(once).toContain("at most $0.30");
    expect(once).toContain("Thrifty leaves logic changes");
    const long = await page("mode=thrifty&hours=6");
    expect(long).toContain("at most $1.00");
    expect(long).toContain("cost the same over 6 hours");
    expect(await page("model=big")).toContain("With one model chosen");
  });
});

describe("the report link", () => {
  it("points at this computer's control page", () => {
    expect(reportLink("2026-01-02")).toBe("http://127.0.0.1:4173/report/2026-01-02/report.html");
  });

  let base = "";
  const page = async (route: string): Promise<string> => (await fetch(`${base}${route}`)).text();

  beforeAll(async () => {
    await new Promise<void>((resolve) => reports.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${String((reports.address() as AddressInfo).port)}`;
  });
  afterAll(async () => {
    reports.close();
    await rm(runsDir, { recursive: true, force: true });
  });

  it("links the latest report, serves it, and serves nothing else", async () => {
    const status = await page("/status");
    expect(status).toContain("S-01 started\n&lt;out&gt;");
    expect(status).toContain('href="/report/2026-01-02/report.html"');
    expect(await page("/report/2026-01-02/report.html")).toBe("<h1>the report</h1>");
    for (const route of ["/nothing", "/report/2026-01-02/events.jsonl", "/report/..%2F/report.html"]) {
      expect((await fetch(`${base}${route}`)).status).toBe(404);
    }
  });
});

describe("the runner", () => {
  const until = async (done: () => boolean): Promise<void> => {
    while (!done()) await new Promise((resolve) => setTimeout(resolve, 20));
  };

  it("runs one command at a time, keeps its output and can stop it", async () => {
    let reports = 0;
    const runner = createRunner(
      (mode, _hours, model) => [process.execPath, "-e", `console.log("${mode} ${model}"); setInterval(() => {}, 1000)`],
      process.cwd(),
      (startedAt) => { reports += 1; return Promise.resolve(startedAt > 0 ? "said by afterStop" : ""); }
    );
    expect(runner.start("thrifty", 0, "gemini")).toBe(true);
    expect(runner.start("thrifty", 0, "gemini")).toBe(false);
    await until(() => runner.output().includes("thrifty gemini"));
    runner.stop();
    await until(() => !runner.running());
    expect(runner.output()).toContain("said by afterStop");
    expect(reports).toBe(1);
  }, 30_000);
});
