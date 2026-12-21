import type { AgentEvent } from "../core/events.js";
import { withOutcome, type IssueEntry, type NightReport, type Outcome } from "./model.js";

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const labels: Readonly<Record<Outcome, string>> = {
  ready: "Fix awaiting confirmation",
  confirmed: "Fix confirmed on main",
  refused: "Refused",
  quarantined: "Failed, quarantined",
  deferred: "Deferred",
  skipped: "Already has a pull request",
  unfinished: "Not finished"
};

function link(href: string, text: string): string {
  return `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>`;
}

export function issueLink(report: NightReport, issueKey: string): string {
  if (report.projectKey === null) return escapeHtml(issueKey);
  const query = `id=${encodeURIComponent(report.projectKey)}&open=${encodeURIComponent(issueKey)}`;
  return link(`https://sonarcloud.io/project/issues?${query}`, "SonarQube issue");
}

/** Refused and deferred issues have no change to point at, so only real links appear. */
export function links(report: NightReport, entry: IssueEntry): string {
  const items = [issueLink(report, entry.issueKey)];
  if (entry.prUrl !== null) {
    items.push(link(entry.prUrl, "pull request"));
    if (entry.commitSha !== null) {
      items.push(link(`${entry.prUrl}/commits/${entry.commitSha}`, `commit ${entry.commitSha.slice(0, 7)}`));
    }
  }
  return items.join(" · ");
}

export function rawSteps(steps: readonly AgentEvent[], title = "Raw events"): string {
  const json = steps.map((step) => JSON.stringify(step)).join("\n");
  return `<details><summary>${escapeHtml(title)}</summary><pre>${escapeHtml(json)}</pre></details>`;
}

function card(report: NightReport, entry: IssueEntry): string {
  const cost = entry.costUsd === null ? "" : ` · cost $${entry.costUsd.toFixed(3)}`;
  const file = entry.file === null ? "" : ` · ${escapeHtml(entry.file)}`;
  return `<article class="entry ${entry.outcome}"><span class="step">${escapeHtml(entry.stepId)}</span><div>
<h3>${labels[entry.outcome]}${file}${entry.needsHuman ? " · needs a person" : ""}</h3>
<p>${escapeHtml(entry.edit ?? entry.summary)}</p>
${entry.edit === null ? "" : `<p>${escapeHtml(entry.summary)}</p>`}
<p class="facts">${escapeHtml(entry.ruleId)} · ${escapeHtml(entry.ts)}${cost}</p>
<p>${links(report, entry)}</p>
${rawSteps(entry.steps)}
</div></article>`;
}

/** Step ids in the order the night produced them, so S-99 comes before S-101. */
export function byStep(entries: readonly IssueEntry[]): readonly IssueEntry[] {
  return [...entries].sort((a, b) => a.stepId.localeCompare(b.stepId, "en", { numeric: true }));
}

/** The time of day of a log timestamp, which is always written in UTC. */
export function clock(ts: string): string {
  return `${ts.slice(11, 16)} UTC`;
}

/** One total, with only the costs Tirion reported for those issues. */
function stat(title: string, entries: readonly IssueEntry[]): string {
  const costs = entries.flatMap((entry) => (entry.costUsd === null ? [] : [entry.costUsd]));
  const cost = costs.length === 0 ? "No cost reported" : `Reported cost: $${costs.reduce((a, b) => a + b, 0).toFixed(3)}`;
  return `<div class="stat"><p>${title}</p><b>${String(entries.length)}</b><p>${cost}</p></div>`;
}

function day(report: NightReport): string {
  const ts = report.notices.find((event) => event.action === "start run")?.ts;
  if (ts === undefined) return `Run ${escapeHtml(report.runId)}`;
  const date = new Date(ts).toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  return `${date} • ${clock(ts)} • run ${escapeHtml(report.runId)}`;
}

function notices(report: NightReport): string {
  const rows = report.notices
    .map((event) => `<li><code>${escapeHtml(event.stepId)}</code> ${escapeHtml(event.ts)} ${escapeHtml(event.change ?? event.action)}</li>`)
    .join("\n");
  return `<section><h2>Run log</h2><ul>${rows}</ul></section>`;
}

export function renderPlain(report: NightReport): string {
  const cost =
    `Reported Tirion cost: $${report.reportedCostUsd.toFixed(3)} (${String(report.tokens)} tokens)` +
    (report.unpricedRuns > 0 ? `. ${String(report.unpricedRuns)} run(s) reported no cost.` : ".");
  const torn = report.skippedLines > 0 ? `<p>${String(report.skippedLines)} log line(s) could not be read.</p>` : "";
  const issues = report.entries.length === 0 ? "<p>No issues in this run.</p>" : byStep(report.entries).map((entry) => card(report, entry)).join("\n");
  return `<h1>Night Shift — Morning Report</h1>
<p class="facts">${day(report)}</p>
<div class="stats">${stat("Fixed", withOutcome(report, "ready", "confirmed"))}${stat("Refused", withOutcome(report, "refused"))}${stat("Failed", withOutcome(report, "quarantined"))}${stat("Deferred", withOutcome(report, "deferred"))}</div>
<p>${escapeHtml(report.wallet ?? "The run has not finished.")}</p>
<p>${escapeHtml(cost)}</p>
${report.downshift === null ? "" : `<p>${escapeHtml(report.downshift.stepId)}: ${escapeHtml(report.downshift.change ?? "")}</p>`}
${torn}
<div class="list">${issues}</div>
${notices(report)}`;
}
