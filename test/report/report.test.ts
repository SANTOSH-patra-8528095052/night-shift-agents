import { describe, expect, it } from "vitest";

import type { AgentEvent } from "../../src/core/events.js";
import { buildReport } from "../../src/report/model.js";
import { escapeHtml, renderPlain } from "../../src/report/plain.js";
import { page } from "../../src/report/write.js";

let n = 0;
function event(fields: Partial<AgentEvent>): AgentEvent {
  n += 1;
  return {
    stepId: `S-${String(n).padStart(2, "0")}`, ts: "2026-01-02T01:00:00.000Z", agent: "worker", action: "x", result: "ok",
    issueKey: null, ruleId: null, gateVerdict: "not_run", commitSha: null, prUrl: null, tokens: null, costUsd: null,
    change: null, ...fields
  };
}

const log: AgentEvent[] = [
  event({ agent: "planner", action: "start run", change: "Started run 2026-01-02 on o/r, Sonar project P_key, mode balanced, $0.00 of $5.00 spent" }),
  event({ agent: "planner", action: "triage issue", issueKey: "A", ruleId: "ts:S1", change: "AUTO src/a.ts:1 ts:S1 | Clause 4" }),
  event({ action: "run tirion", issueKey: "A", ruleId: "ts:S1", tokens: 100, costUsd: 0.05, change: "Tirion run completed." }),
  event({ action: "patch file", issueKey: "A", ruleId: "ts:S1", change: "src/a.ts: removed 1 line \"import x\"" }),
  event({ action: "mark ready", issueKey: "A", ruleId: "ts:S1", gateVerdict: "passed", prUrl: "https://github.test/pull/3", commitSha: "abcdef1234", change: "PR is ready" }),
  event({ agent: "planner", action: "triage issue", result: "refused", issueKey: "B", ruleId: "ts:S2", change: "REFUSE src/auth.ts:2 ts:S2 | Clause 2 <script>" }),
  event({ action: "run tirion", issueKey: "C", ruleId: "ts:S3", tokens: 10, costUsd: null, change: "Tirion run failed" }),
  event({ action: "quarantine job", result: "failed", issueKey: "C", ruleId: "ts:S3", change: "failed twice" }),
  event({ action: "defer job", result: "deferred", issueKey: "D", ruleId: "ts:S4", change: "over budget" }),
  event({ action: "downshift mode", change: "Downshifted from balanced to thrifty" }),
  event({ agent: "planner", action: "finish run", change: "Finished: 1 PRs" })
];

describe("the narrator model", () => {
  const report = buildReport("2026-01-02", log, 1);

  it("sorts every issue by what the log says happened to it", () => {
    const outcomes = Object.fromEntries(report.entries.map((entry) => [entry.issueKey, entry.outcome]));
    expect(outcomes).toEqual({ A: "ready", B: "refused", C: "quarantined", D: "deferred" });
  });

  it("takes each number from a step and says when a cost is missing", () => {
    expect(report.reportedCostUsd).toBeCloseTo(0.05);
    expect(report.unpricedRuns).toBe(1);
    expect(report.tokens).toBe(110);
    expect(report.projectKey).toBe("P_key");
    expect(report.entries[0]).toMatchObject({ prUrl: "https://github.test/pull/3", commitSha: "abcdef1234" });
  });
});

describe("the plain report", () => {
  const html = page(buildReport("2026-01-02", log, 1));

  it("gives every issue its step id and the real change", () => {
    expect(html).toContain("Fix awaiting confirmation");
    expect(html).toContain('removed 1 line &quot;import x&quot;');
    expect(html).toContain("commits/abcdef1234");
    for (const entry of buildReport("2026-01-02", log, 0).entries) expect(html).toContain(entry.stepId);
  });

  it("escapes event text, and gives refused issues no commit or PR link", () => {
    expect(html).not.toContain("<script>");
    const refused = renderPlain(buildReport("r", [log[0] as AgentEvent, log[5] as AgentEvent], 0));
    expect(refused).not.toContain("/commits/");
    expect(refused).toContain("SonarQube issue");
  });

  it("admits unreadable lines and a missing cost", () => {
    expect(html).toContain("1 log line(s) could not be read");
    expect(html).toContain("1 run(s) reported no cost");
    expect(escapeHtml(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
  });
});
