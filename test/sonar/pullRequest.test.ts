import { afterEach, describe, expect, it, vi } from "vitest";

import { createSonarClient } from "../../src/sonar/client.js";
import { parsePullRequestAnalysis, parseRuleName } from "../../src/sonar/parse.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const list = (status: string | undefined): unknown => ({
  pullRequests: [
    { key: "2", commit: { sha: "other" }, status: { qualityGateStatus: "ERROR" } },
    { key: "7", commit: { sha: "abc123" }, ...(status === undefined ? {} : { status: { qualityGateStatus: status } }) }
  ]
});

describe("pull request analysis", () => {
  it("names the analysed commit and the gate for the right pull request", () => {
    expect(parsePullRequestAnalysis(list("OK"), 7)).toEqual({ commitSha: "abc123", gate: "passed" });
    expect(parsePullRequestAnalysis(list("ERROR"), 7)).toEqual({ commitSha: "abc123", gate: "failed" });
    expect(parsePullRequestAnalysis(list("NONE"), 7)).toEqual({ commitSha: "abc123", gate: "pending" });
  });

  it("returns null until Sonar has analysed the pull request", () => {
    expect(parsePullRequestAnalysis(list("OK"), 9)).toBeNull();
    expect(parsePullRequestAnalysis(list(undefined), 7)).toBeNull();
  });

  it("rejects a malformed answer instead of guessing", () => {
    expect(() => parsePullRequestAnalysis({}, 7)).toThrow(/Invalid Sonar response/);
    expect(() => parsePullRequestAnalysis(list("SURPRISE"), 7)).toThrow(/Invalid Sonar response/);
    expect(() => parseRuleName({ rule: {} })).toThrow(/Invalid Sonar response/);
    expect(parseRuleName({ rule: { name: "Unused imports" } })).toBe("Unused imports");
  });
});

describe("anonymous reads of a public project", () => {
  it("sends no Authorization header without a token, and asks for the right pull request", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string> });
      return Promise.resolve(new Response(JSON.stringify(list("OK")), { status: 200 }));
    });

    const analysis = await createSonarClient("https://sonar.test", null).getPullRequestAnalysis("P", 7);

    expect(analysis?.gate).toBe("passed");
    expect(seen[0]?.url).toBe("https://sonar.test/api/project_pull_requests/list?project=P");
    expect(seen[0]?.headers).not.toHaveProperty("Authorization");
  });

  it("still sends the token when there is one, and still refuses a bad one", async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
      seen.push(init.headers as Record<string, string>);
      return Promise.resolve(new Response(JSON.stringify({ rule: { name: "Rule" } }), { status: 200 }));
    });

    expect(await createSonarClient("https://sonar.test", "tok").getRuleName("org", "typescript:S1")).toBe("Rule");
    expect(seen[0]?.Authorization).toBe("Bearer tok");
    expect(() => createSonarClient("https://sonar.test", "")).toThrow(/token is empty/);
  });
});
