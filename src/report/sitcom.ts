import { escapeHtml, links, rawSteps } from "./plain.js";
import { withOutcome, type IssueEntry, type NightReport, type Outcome } from "./model.js";

/** Themed words live only here, in the display layer. Internal names stay neutral. */
const stamps: Readonly<Record<Outcome, string>> = {
  ready: "APPROVED (fix awaiting confirmation)",
  confirmed: "APPROVED and confirmed on main",
  refused: "REFUSED — reason logged",
  quarantined: "DOGHOUSED",
  deferred: "DEFERRED to tomorrow",
  skipped: "ALREADY HAS A PR",
  unfinished: "NOT FINISHED"
};

const lines: Readonly<Record<Outcome, string>> = {
  ready: "Excellent. Just as I planned. Obviously.",
  confirmed: "Look at us. A functioning organisation.",
  refused: "I've assessed the risks. They're mostly your problem.",
  quarantined: "Somebody's getting a performance review.",
  deferred: "We're running out of coffee money.",
  skipped: "Wait. It actually worked?",
  unfinished: "Interesting. That's not how I pictured it."
};

/** The title comes from what the log says happened, never from a fixed string. */
export function episodeTitle(report: NightReport): string {
  const count = (outcome: Outcome): number => withOutcome(report, outcome).length;
  if (report.resumes.length > 0) return "The One Where the Replacement Clocked In";
  if (count("quarantined") > 0) return `The One With the ${String(count("quarantined"))} Doghoused`;
  if (count("refused") > 1 && count("ready") + count("confirmed") === 0) {
    return `The One With the ${String(count("refused"))} Refusals`;
  }
  if (count("ready") + count("confirmed") > 0) return "The One Where the Tests Finally Pass";
  if (report.entries.length === 0) return "The One Where Nothing Happened";
  return "The One Where Everything Waited Until Tomorrow";
}

/** Chosen from a small fixed set by how the night went. */
export function panelSet(report: NightReport): "clean" | "crash" | "refusals" {
  if (report.resumes.length > 0) return "crash";
  return withOutcome(report, "refused").length > withOutcome(report, "ready", "confirmed").length ? "refusals" : "clean";
}

function panel(name: string, caption: string, label: string): string {
  return `<figure class="panel"><svg viewBox="0 0 120 80" role="img" aria-label="${escapeHtml(label)}">` +
    `<rect width="120" height="80" fill="#f3e9d2"/><circle cx="35" cy="35" r="12" fill="#556b2f"/>` +
    `<rect x="25" y="47" width="20" height="25" fill="#556b2f"/><circle cx="85" cy="45" r="8" fill="#b8860b"/>` +
    `<rect x="78" y="53" width="14" height="19" fill="#b8860b"/><text x="4" y="10" font-size="6">${escapeHtml(name)}</text></svg>` +
    `<figcaption>${escapeHtml(caption)}</figcaption></figure>`;
}

function comic(report: NightReport): string {
  const first = report.entries[0];
  const set = panelSet(report);
  return `<div class="comic" data-set="${set}">` +
    panel("The Big Boss", `${first?.stepId ?? "S-01"} · Alright, here's the plan. You're gonna love it. You're doing all the work.`, "The Big Boss") +
    panel("The Little Guy", `${String(report.entries.length)} issues. You have got to be kidding me.`, "The Little Guy") +
    panel("Clock out", report.wallet ?? "Clock out. We're done here.", "Clock out") + "</div>";
}

function row(report: NightReport, entry: IssueEntry): string {
  const cost = entry.costUsd === null ? "" : ` • COST: $${entry.costUsd.toFixed(3)}`;
  const file = entry.file === null ? "" : `FILE: ${escapeHtml(entry.file)} • `;
  return `<article class="entry ${entry.outcome}"><h3>${escapeHtml(entry.stepId)} · ${stamps[entry.outcome]}</h3>
<p><em>${escapeHtml(lines[entry.outcome])}</em></p><p>${escapeHtml(entry.edit ?? entry.summary)}</p>
${entry.edit === null ? "" : `<p>${escapeHtml(entry.summary)}</p>`}
<p class="facts">[${file}RULE: ${escapeHtml(entry.ruleId)} • STATUS: ${entry.outcome}${cost}]</p>
<p>${links(report, entry)}</p>${rawSteps(entry.steps)}</article>`;
}

function card(report: NightReport, title: string, entries: readonly IssueEntry[]): string {
  return `<section><h2>${escapeHtml(title)} (${String(entries.length)})</h2>${entries.length === 0 ? "<p>None.</p>" : entries.map((e) => row(report, e)).join("\n")}</section>`;
}

/** Counts per verdict, and the Coffee Fund as the log last reported it. */
function statusStrip(report: NightReport): string {
  const count = (...outcomes: readonly Outcome[]): string => String(withOutcome(report, ...outcomes).length);
  const money = /\$(\d+\.\d+) of \$(\d+\.\d+) spent/.exec(report.wallet ?? "");
  const fund = money === null ? "" :
    `<span>Coffee Fund <meter min="0" max="${money[2] ?? "0"}" value="${money[1] ?? "0"}"></meter> $${money[1] ?? ""} of $${money[2] ?? ""}</span>`;
  return `<p class="strip"><span>Fixed ${count("ready", "confirmed")}</span><span>Refused ${count("refused")}</span>` +
    `<span>Doghoused ${count("quarantined")}</span><span>Deferred ${count("deferred")}</span>${fund}</p>`;
}

/** PRs still waiting for a person to approve them. */
function bossBar(report: NightReport, waiting: readonly IssueEntry[]): string {
  if (waiting.length === 0) return "";
  const items = waiting.map((e) => `<li><code>${escapeHtml(e.stepId)}</code> ${links(report, e)}</li>`).join("");
  return `<aside class="boss"><strong>GET THE BOSS</strong> We need an adult in the room.<ul>${items}</ul></aside>`;
}

export function renderSitcom(report: NightReport, hasAudio = false): string {
  const needsYou = withOutcome(report, "ready").filter((e) => e.needsHuman);
  const did = withOutcome(report, "ready", "confirmed").filter((e) => !needsYou.includes(e));
  const audio = hasAudio ? `<p>Play the morning voicemail<br><audio controls preload="none" src="report.mp3"></audio></p>` : "";
  const rest = [...needsYou, ...withOutcome(report, "quarantined", "deferred", "unfinished")];
  const shift = report.downshift === null ? "" : `<p>${escapeHtml(report.downshift.stepId)}: ${escapeHtml(report.downshift.change ?? "")}</p>`;
  const crash = report.resumes.map((e) => `<div class="interlude">${escapeHtml(e.stepId)} · The Replacement has clocked in. ${escapeHtml(e.change ?? "")}</div>`).join("");
  return `<h1>THE DAILY SHENANIGANS</h1><p class="facts">${escapeHtml(episodeTitle(report))} · run ${escapeHtml(report.runId)}</p>
<p>${escapeHtml(report.wallet ?? "The shift is not over.")}</p>${statusStrip(report)}${shift}${audio}${crash}${comic(report)}
${card(report, "What I Actually Did", did)}
${card(report, "What I Wouldn't Touch", withOutcome(report, "refused"))}
${card(report, "Your Problem Now", rest)}
${card(report, "Already handled", withOutcome(report, "skipped"))}
${bossBar(report, needsYou)}
<section><h2>Full timeline</h2><ol>${[...report.entries].sort((a, b) => a.stepId.localeCompare(b.stepId, "en", { numeric: true })).map((e) => `<li><code>${escapeHtml(e.stepId)}</code> ${stamps[e.outcome]} — ${escapeHtml(e.edit ?? e.summary)}</li>`).join("")}</ol></section>`;
}
