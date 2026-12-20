import path from "node:path";
import { readFile } from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSonarClient } from "../../src/sonar/client.js";
import type { SonarClient } from "../../src/sonar/client.js";

const TOKEN = "SECRET_TOKEN_123";
const PROJECT = "SANTOSH-patra-8528095052_night-shift-sandbox";

type Reply = (init: RequestInit | undefined) => Response | Promise<Response>;
type JsonObject = Record<string, unknown>;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Reply =>
  () => new Response(JSON.stringify(body), { status, headers });

const networkError: Reply = () =>
  Promise.reject(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }));

/** Answers calls in order, repeating the last reply, and records each URL. */
function serve(...replies: Reply[]): URL[] {
  const urls: URL[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const reply = replies[Math.min(urls.length, replies.length - 1)];
    urls.push(new URL(url));
    if (reply === undefined) throw new Error("no reply configured");
    return Promise.resolve(reply(init));
  });
  return urls;
}

async function settle<T>(work: Promise<T>): Promise<PromiseSettledResult<T>> {
  const settled = Promise.allSettled([work]);
  await vi.runAllTimersAsync();
  const [result] = await settled;
  return result;
}

async function valueOf<T>(work: Promise<T>): Promise<T> {
  const result = await settle(work);
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function errorOf(work: Promise<unknown>): Promise<Error> {
  const result = await settle(work);
  if (result.status === "fulfilled") throw new Error("expected a rejection");
  if (!(result.reason instanceof Error)) throw new Error("expected an Error");
  return result.reason;
}

const client = (): SonarClient => createSonarClient("https://sonar.test///", TOKEN);

function rawIssue(overrides: JsonObject = {}): JsonObject {
  return {
    key: "K-1",
    rule: "typescript:S1128",
    type: "CODE_SMELL",
    severity: "MINOR",
    status: "OPEN",
    tags: ["unused"],
    impacts: [{ softwareQuality: "MAINTAINABILITY", severity: "LOW" }],
    project: "proj",
    component: "proj:src/app.ts",
    line: 3,
    message: "Remove this import.",
    ...overrides
  };
}

function without(field: string): JsonObject {
  return Object.fromEntries(Object.entries(rawIssue()).filter(([name]) => name !== field));
}

function page(issues: readonly unknown[], total = issues.length, extra: JsonObject = {}): JsonObject {
  return { paging: { pageIndex: 1, pageSize: 100, total }, issues, ...extra };
}

async function fixture(name: string): Promise<unknown> {
  const file = path.join(process.cwd(), "test", "fixtures", "sonar", name);
  const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
  return parsed;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("fetchOpenIssues", () => {
  it("maps a real issue", async () => {
    serve(json(await fixture("issue-single.json")));
    expect(await valueOf(client().fetchOpenIssues(PROJECT))).toStrictEqual([
      {
        key: "AaKR2onLRcO1fDCAFC3c",
        rule: "css:S4649",
        type: "BUG",
        severity: "MAJOR",
        tags: [],
        impacts: [{ softwareQuality: "RELIABILITY", severity: "MEDIUM" }],
        component: "coverage/base.css",
        line: 6,
        message: "Missing generic font family"
      }
    ]);
  });

  it("keeps the security impact of a real vulnerability", async () => {
    serve(json(await fixture("issues-page1.json")));
    const issues = await valueOf(client().fetchOpenIssues(PROJECT));
    expect(issues).toHaveLength(41);
    const found = issues.find((issue) => issue.rule === "typescript:S5689");
    expect(found?.type).toBe("VULNERABILITY");
    expect(found?.component).toBe("src/app.ts");
    expect(found?.impacts).toStrictEqual([{ softwareQuality: "SECURITY", severity: "LOW" }]);
  });

  it("asks for every unresolved issue, not one status", async () => {
    const urls = serve(json(page([])));
    expect(await valueOf(client().fetchOpenIssues("proj", "main"))).toStrictEqual([]);
    expect(urls[0]?.href).toBe(
      "https://sonar.test/api/issues/search?componentKeys=proj&branch=main&resolved=false&ps=100&p=1"
    );
  });

});

describe("fetchOpenIssues paging and mapping", () => {
  it("joins pages", async () => {
    const all = Array.from({ length: 101 }, (_, i) => rawIssue({ key: `K-${String(i)}` }));
    const urls = serve(json(page(all.slice(0, 100), 101)), json(page(all.slice(100), 101)));
    const issues = await valueOf(client().fetchOpenIssues("proj"));
    expect(issues).toHaveLength(101);
    expect(issues[100]?.key).toBe("K-100");
    expect(urls.map((url) => url.searchParams.get("p"))).toStrictEqual(["1", "2"]);
  });

  it.each([
    ["fewer issues than the total", page([rawIssue()], 2)],
    ["issues with a zero total", page([rawIssue()], 0)],
    ["a repeated key", page([rawIssue(), rawIssue()])]
  ])("rejects %s", async (_name, body) => {
    serve(json(body));
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toMatch(/incomplete/i);
  });

  it.each([
    ["SECURITY_HOTSPOT", "SECURITY_HOTSPOT"],
    ["SOMETHING_NEW", "UNKNOWN"]
  ])("does not turn type %s into BUG", async (raw, expected) => {
    serve(json(page([rawIssue({ type: raw })])));
    expect((await valueOf(client().fetchOpenIssues("proj")))[0]?.type).toBe(expected);
  });

  it("uses null for an issue with no line and keeps colons in project keys out of paths", async () => {
    serve(json(page([{ ...without("line"), project: "org:app", component: "org:app:src/a.ts" }])));
    const [issue] = await valueOf(client().fetchOpenIssues("org:app"));
    expect(issue?.line).toBeNull();
    expect(issue?.component).toBe("src/a.ts");
  });
});

describe("malformed issue data", () => {
  it.each([
    "key", "rule", "type", "severity", "tags", "impacts", "project", "component", "message"
  ])("rejects an issue without %s", async (field) => {
    serve(json(page([without(field)])));
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toContain(field);
  });

  it.each([
    ["line", "3"],
    ["line", null],
    ["tags", ["ok", 1]],
    ["impacts", [{ severity: "LOW" }]],
    ["impacts", ["SECURITY"]],
    ["key", ""],
    ["component", "other:src/app.ts"]
  ])("rejects a bad %s: %j", async (field, value) => {
    serve(json(page([rawIssue({ [field]: value })])));
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toContain(field);
  });

  it.each([
    ["{}", {}],
    ["null", null],
    ["a list", []],
    ["no paging", { issues: [] }],
    ["no issues", { paging: { total: 0 } }],
    ["a text total", { paging: { total: "0" }, issues: [] }]
  ])("rejects a body that is %s", async (_name, body) => {
    serve(json(body));
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toMatch(/^Invalid Sonar/);
    expect((await errorOf(client().verifyIssue("K-1"))).message).toMatch(/^Invalid Sonar/);
  });

  it("rejects a body that is not JSON without retrying", async () => {
    const urls = serve(() => new Response("<html>"));
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toMatch(/not valid JSON/);
    expect(urls).toHaveLength(1);
  });
});

describe("getGateStatus", () => {
  it("reads a real failed gate by branch", async () => {
    const urls = serve(json(await fixture("gate-status.json")));
    expect(await valueOf(client().getGateStatus("proj", { branch: "main" }))).toBe("failed");
    expect(urls[0]?.href).toBe(
      "https://sonar.test/api/qualitygates/project_status?projectKey=proj&branch=main"
    );
  });

  it("reads a gate by pull request", async () => {
    const urls = serve(json({ projectStatus: { status: "OK" } }));
    expect(await valueOf(client().getGateStatus("proj", { pullRequest: 7 }))).toBe("passed");
    expect(urls[0]?.href).toBe(
      "https://sonar.test/api/qualitygates/project_status?projectKey=proj&pullRequest=7"
    );
  });

  it.each([
    ["NONE", "pending"],
    ["WARN", "failed"]
  ])("maps %s to %s", async (status, expected) => {
    serve(json({ projectStatus: { status } }));
    expect(await valueOf(client().getGateStatus("proj", { pullRequest: 7 }))).toBe(expected);
  });

});

describe("getGateStatus when there is no clear answer", () => {
  it.each([
    "Component 'proj' of pull request '7' not found",
    "Component 'proj' on branch 'x' not found"
  ])("is pending before the first analysis: %s", async (msg) => {
    serve(json({ errors: [{ msg }] }, 404));
    expect(await valueOf(client().getGateStatus("proj", { pullRequest: 7 }))).toBe("pending");
  });

  it("rejects any other 404", async () => {
    serve(json({ errors: [{ msg: "Unknown url" }] }, 404));
    const error = await errorOf(client().getGateStatus("proj", { pullRequest: 7 }));
    expect(error.message).toContain("404");
  });

  it.each([{}, { projectStatus: {} }, { projectStatus: { status: "GREEN" } }])(
    "rejects %j",
    async (body) => {
      serve(json(body));
      const error = await errorOf(client().getGateStatus("proj", { branch: "main" }));
      expect(error.message).toMatch(/^Invalid Sonar/);
    }
  );

  it.each([{ branch: " " }, { pullRequest: 0 }, { pullRequest: 1.5 }])(
    "refuses the target %j without a request",
    async (target) => {
      const urls = serve(json({ projectStatus: { status: "OK" } }));
      await errorOf(client().getGateStatus("proj", target));
      expect(urls).toHaveLength(0);
    }
  );
});

const FILE = { key: "proj:src/app.ts", enabled: true };
const FIXED = { status: "CLOSED", resolution: "FIXED" };

describe("verifyIssue", () => {
  it("asks for the key whatever its status", async () => {
    const urls = serve(json(page([rawIssue()])));
    await valueOf(client().verifyIssue("K-1"));
    expect(urls[0]?.href).toBe("https://sonar.test/api/issues/search?issues=K-1&ps=1&p=1");
  });

  it.each(["OPEN", "CONFIRMED", "REOPENED"])("%s is open", async (status) => {
    serve(json(page([rawIssue({ status })], 1, { components: [FILE] })));
    expect(await valueOf(client().verifyIssue("K-1"))).toBe("open");
  });

  it("is resolved when analysis closed it as fixed in a file that still exists", async () => {
    serve(json(page([rawIssue(FIXED)], 1, { components: [FILE] })));
    expect(await valueOf(client().verifyIssue("K-1"))).toBe("resolved");
  });

  it.each([
    ["an unknown key", page([])],
    ["a fixed issue whose file left the analysis",
      page([rawIssue(FIXED)], 1, { components: [{ ...FILE, enabled: false }] })],
    ["a fixed issue with no file record", page([rawIssue(FIXED)], 1, { components: [] })],
    ["a removed issue",
      page([rawIssue({ status: "CLOSED", resolution: "REMOVED" })], 1, { components: [FILE] })],
    ["a false positive",
      page([rawIssue({ status: "RESOLVED", resolution: "FALSE-POSITIVE" })], 1, { components: [FILE] })],
    ["a manual fixed mark",
      page([rawIssue({ status: "RESOLVED", resolution: "FIXED" })], 1, { components: [FILE] })],
    ["a status we do not know", page([rawIssue({ status: "LATER" })], 1, { components: [FILE] })]
  ])("is unknown for %s", async (_name, body) => {
    serve(json(body));
    expect(await valueOf(client().verifyIssue("K-1"))).toBe("unknown");
  });

});

describe("verifyIssue with bad input", () => {
  it.each([
    ["another key", page([rawIssue({ key: "K-2" })])],
    ["no status", page([without("status")])],
    ["a total without issues", page([], 1)]
  ])("rejects %s", async (_name, body) => {
    serve(json(body));
    expect((await errorOf(client().verifyIssue("K-1"))).message).toMatch(/Sonar/);
  });

  it("refuses an empty key without a request", async () => {
    const urls = serve(json(page([])));
    await errorOf(client().verifyIssue(""));
    expect(urls).toHaveLength(0);
  });
});

const ok = json(page([]));

describe("retries", () => {

  it.each([
    ["a dropped connection", networkError],
    ["429", json({}, 429)],
    ["503", json({}, 503)]
  ])("recovers from %s after two seconds", async (_name, failure) => {
    const urls = serve(failure, ok);
    const start = Date.now();
    await valueOf(client().fetchOpenIssues("proj"));
    expect(urls).toHaveLength(2);
    expect(Date.now() - start).toBe(2000);
  });

  it("gives up after four attempts with growing waits", async () => {
    const urls = serve(json({}, 429));
    const start = Date.now();
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toContain("429");
    expect(urls).toHaveLength(4);
    expect(Date.now() - start).toBe(14_000);
  });

  it("retries timeouts", async () => {
    const hang: Reply = (init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    const urls = serve(hang, hang, hang, hang);
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toMatch(/timed out/);
    expect(urls).toHaveLength(4);
  });

});

describe("retry limits", () => {
  it("honours Retry-After in seconds and as a date", async () => {
    vi.setSystemTime(new Date("2026-12-20T00:00:00Z"));
    const start = Date.now();
    serve(json({}, 429, { "Retry-After": "20" }), ok);
    await valueOf(client().fetchOpenIssues("proj"));
    expect(Date.now() - start).toBe(20_000);

    serve(json({}, 503, { "Retry-After": "Sun, 20 Dec 2026 00:01:00 GMT" }), ok);
    await valueOf(client().fetchOpenIssues("proj"));
    expect(Date.now() - start).toBe(60_000);
  });

  it("gives up rather than retry sooner than a very long Retry-After", async () => {
    const urls = serve(json({}, 429, { "Retry-After": "3600" }), ok);
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toContain("3600");
    expect(urls).toHaveLength(1);
  });

  it("does not retry 403", async () => {
    const urls = serve(json({}, 403));
    expect((await errorOf(client().fetchOpenIssues("proj"))).message).toContain("403");
    expect(urls).toHaveLength(1);
  });
});

describe("token safety", () => {
  it.each([
    ["an echoed message", json({ errors: [{ msg: `bad ${TOKEN}` }] }, 400)],
    ["a network error", (): Promise<Response> => Promise.reject(new TypeError(`Bearer ${TOKEN}`))]
  ])("keeps the token out of %s", async (_name, reply) => {
    serve(reply);
    const error = await errorOf(client().fetchOpenIssues("proj"));
    expect(`${error.stack ?? ""} ${JSON.stringify(error)}`).not.toContain(TOKEN);
    expect(error.cause).toBeUndefined();
  });

  it.each(["", "line\nbreak"])("refuses the token %j without printing it", (token) => {
    const create = (): SonarClient => createSonarClient("https://sonar.test", token);
    expect(create).toThrow(/^Sonar token is empty or has invalid characters$/);
  });
});
