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

export function rawSteps(steps: readonly AgentEvent[]): string {
  const json = steps.map((step) => JSON.stringify(step)).join("\n");
  return `<details><summary>Raw events</summary><pre>${escapeHtml(json)}</pre></details>`;
}

function card(report: NightReport, entry: IssueEntry): string {
  const cost = entry.costUsd === null ? "" : ` · cost $${entry.costUsd.toFixed(3)}`;
  return `<article class="entry ${entry.outcome}">
<h3>${escapeHtml(entry.stepId)} · ${labels[entry.outcome]}${entry.needsHuman ? " · needs a person" : ""}</h3>
<p>${escapeHtml(entry.edit ?? entry.summary)}</p>
${entry.edit === null ? "" : `<p>${escapeHtml(entry.summary)}</p>`}
<p class="facts">${escapeHtml(entry.ruleId)} · ${escapeHtml(entry.ts)}${cost}</p>
<p>${links(report, entry)}</p>
${rawSteps(entry.steps)}
</article>`;
}

function section(report: NightReport, title: string, entries: readonly IssueEntry[]): string {
  const body = entries.length === 0 ? "<p>None.</p>" : entries.map((entry) => card(report, entry)).join("\n");
  return `<section><h2>${escapeHtml(title)} (${String(entries.length)})</h2>${body}</section>`;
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
  return `<h1>Night Shift — ${escapeHtml(report.runId)}</h1>
<p>${escapeHtml(report.wallet ?? "The run has not finished.")}</p>
<p>${escapeHtml(cost)}</p>
${report.downshift === null ? "" : `<p>${escapeHtml(report.downshift.stepId)}: ${escapeHtml(report.downshift.change ?? "")}</p>`}
${torn}
${section(report, "Fixed", withOutcome(report, "ready", "confirmed"))}
${section(report, "Refused", withOutcome(report, "refused"))}
${section(report, "Failed", withOutcome(report, "quarantined"))}
${section(report, "Deferred, skipped or unfinished", withOutcome(report, "deferred", "skipped", "unfinished"))}
${notices(report)}`;
}
