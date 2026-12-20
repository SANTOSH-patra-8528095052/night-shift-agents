/* eslint-disable max-lines-per-function */
import { describe, expect, it, vi } from "vitest";

import path from "node:path";
import { readFile } from "node:fs/promises";

import { createSonarClient } from "../../src/sonar/client.js";
import type { SonarIssue } from "../../src/sonar/client.js";

function loadFixtureJson<T>(name: string): Promise<T> {
  const filePath = path.join(process.cwd(), "test", "fixtures", "sonar", name);
  return readFile(filePath, "utf8").then((raw) => JSON.parse(raw) as T);
}

type RawSonarIssue = {
  key?: string;
  rule?: string;
  type?: string;
  severity?: string;
  tags?: readonly string[];
  component?: string;
  line?: number;
  message?: string;
};

function stripComponentPrefix(component: string): string {
  const idx = component.indexOf(":");
  return idx === -1 ? component : component.slice(idx + 1);
}

function normalizeIssueType(typeRaw: unknown): SonarIssue["type"] {
  if (typeRaw === "BUG") return "BUG";
  if (typeRaw === "VULNERABILITY") return "VULNERABILITY";
  if (typeRaw === "CODE_SMELL") return "CODE_SMELL";
  return "BUG";
}

function mapRawToExpected(issue: RawSonarIssue): SonarIssue {
  const type = normalizeIssueType(issue.type);
  const tags = Array.isArray(issue.tags) ? issue.tags.slice() : [];
  return {
    key: issue.key ?? "",
    rule: issue.rule ?? "",
    type,
    severity: issue.severity ?? "",
    tags,
    component: stripComponentPrefix(issue.component ?? ""),
    line: typeof issue.line === "number" ? issue.line : null,
    message: issue.message ?? ""
  };
}

function makeResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

async function withMockFetch(
  fetchMock: typeof fetch,
  fn: () => Promise<unknown>
): Promise<void> {
  const orig = globalThis.fetch;
  globalThis.fetch = fetchMock;
  try {
    await fn();
  } finally {
    globalThis.fetch = orig;
  }
}

async function caseMapsFixturePageIssuesIntoSonarIssue(
  baseUrl: string,
  token: string
): Promise<void> {
  const fixture = await loadFixtureJson<{
    issues: RawSonarIssue[];
    paging: { total: number };
    total: number;
  }>("issues-page1.json");

  const fetchMock = vi.fn((_url: string) => {
    const p = new URL(_url).searchParams.get("p");
    if (p !== "1") throw new Error("expected page 1");
    return makeResponse(200, fixture);
  }) as unknown as typeof fetch;

  async function run(): Promise<void> {
    const client = createSonarClient(baseUrl, token);
    const got = await client.fetchOpenIssues("my-project");
    const expected = fixture.issues.map(mapRawToExpected);
    expect(got).toStrictEqual(expected);
  }

  await withMockFetch(fetchMock, run);
}

describe("sonar client", () => {
  const baseUrl = "https://sonar.test";
  const token = "SECRET_TOKEN_123";

  it("maps fixture page issues into SonarIssue", async () => {
    await caseMapsFixturePageIssuesIntoSonarIssue(baseUrl, token);
  });

  it("strips component prefix before ':'", async () => {
    const fixture = await loadFixtureJson<{
      issues: RawSonarIssue[];
      paging: { total: number };
      total: number;
    }>("issue-single.json");

    const fetchMock = vi.fn(() => makeResponse(200, fixture)) as unknown as typeof fetch;

    await withMockFetch(fetchMock, async () => {
      const client = createSonarClient(baseUrl, token);
      const got = await client.fetchOpenIssues("my-project");

      expect(got.length).toBe(1);
      const issue = got[0];
      if (!issue) throw new Error("missing issue");

      const expectedComponent = stripComponentPrefix(fixture.issues[0]?.component ?? "");
      expect(issue.component).toBe(expectedComponent);
      expect(issue.component.includes(":"))
        .toBe(false);
    });
  });

  it("two pages return the union", async () => {
    const fixture = await loadFixtureJson<{ issues: RawSonarIssue[] }>("issues-page1.json");

    const total = 101;
    const allIssues: RawSonarIssue[] = [];

    for (let i = 0; i < total; i++) {
      const src = fixture.issues[i % fixture.issues.length];
      if (!src) throw new Error("missing fixture issue");

      allIssues.push({
        ...src,
        key: `${src.key ?? "issue"}-${String(i)}`,
        component: src.component ?? ""
      });
    }

    const fetchMock = vi.fn((url: string) => {
      const u = new URL(url);
      const pStr = u.searchParams.get("p");
      const psStr = u.searchParams.get("ps");
      if (!pStr || !psStr) throw new Error("missing p/ps");

      const p = Number(pStr);
      const ps = Number(psStr);
      const pageIssues = allIssues.slice((p - 1) * ps, p * ps);

      return makeResponse(200, {
        total,
        p,
        ps,
        paging: { pageIndex: p, pageSize: ps, total },
        issues: pageIssues
      });
    }) as unknown as typeof fetch;

    await withMockFetch(fetchMock, async () => {
      const client = createSonarClient(baseUrl, token);
      const got = await client.fetchOpenIssues("my-project");

      expect(got).toHaveLength(total);
      const first = got[0];
      const last = got[100];
      if (!first || !last) throw new Error("missing bounds");

      expect(first.key).toBe(allIssues[0]?.key ?? "");
      expect(last.key).toBe(allIssues[100]?.key ?? "");
    });
  });

  it("one 429 then 200 succeeds", async () => {
    const fixture = await loadFixtureJson<{
      issues: RawSonarIssue[];
      paging: { total: number };
      total: number;
    }>("issue-single.json");

    let calls = 0;
    const fetchMock = vi.fn(() => {
      calls++;
      if (calls === 1) return makeResponse(429, { issues: [], paging: { total: 0 } });
      return makeResponse(200, fixture);
    }) as unknown as typeof fetch;

    await withMockFetch(fetchMock, async () => {
      const client = createSonarClient(baseUrl, token);
      const got = await client.fetchOpenIssues("my-project");
      expect(calls).toBe(2);
      expect(got).toHaveLength(1);
    });
  });

  it("four 429 responses throw", async () => {
    let calls = 0;
    const fetchMock = vi.fn(() => {
      calls++;
      return makeResponse(429, { issues: [], paging: { total: 0 } });
    }) as unknown as typeof fetch;

    await withMockFetch(fetchMock, async () => {
      const client = createSonarClient(baseUrl, token);
      await expect(client.fetchOpenIssues("my-project")).rejects.toThrow(/429/);
      expect(calls).toBe(4);
    });
  });

  it("403 throws immediately without retry and error does not contain token", async () => {
    const fetchMock = vi.fn(() => makeResponse(403, { errors: [{ msg: "forbidden" }] })) as unknown as typeof fetch;

    await withMockFetch(fetchMock, async () => {
      const client = createSonarClient(baseUrl, token);
      let err: unknown;
      try {
        await client.fetchOpenIssues("my-project");
      } catch (e) {
        err = e;
      }

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(err).toBeInstanceOf(Error);
      const msg = (err as Error).message;
      expect(msg).toContain("403");
      expect(msg).not.toContain(token);
    });
  });

  it("request that never resolves is aborted at the timeout", async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      if (_url.length === -1) return;
      const signal = init?.signal;

      return new Promise((_resolve, reject) => {
        if (!signal) return;
        if (signal.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }

        signal.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as unknown as typeof fetch;

    const client = createSonarClient(baseUrl, token);
    const p = withMockFetch(fetchMock, () => client.fetchOpenIssues("my-project"));

    vi.advanceTimersByTime(30000);
    await expect(p).rejects.toThrow(/aborted|timeout/i);

    vi.useRealTimers();
  });
});
