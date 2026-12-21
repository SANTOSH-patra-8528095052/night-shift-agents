import type { AgentEvent } from "../core/events.js";
import { cassette, computer, type Mood } from "./art.js";
import { byStep, clock, escapeHtml, links, rawSteps } from "./plain.js";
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

function panel(mood: Mood, heading: string, caption: string): string {
  return `<figure class="panel"><p class="tag">${escapeHtml(heading)}</p>${computer(mood, escapeHtml(heading))}` +
    `<figcaption>${escapeHtml(caption)}</figcaption></figure>`;
}

function timed(event: { readonly ts: string } | undefined, text: string): string {
  return event === undefined ? text : `${clock(event.ts)} // ${text}`;
}

/** The middle beat shows the worst thing the log recorded, and stays calm when there was none. */
function middlePanel(report: NightReport): string {
  const little = `${String(report.entries.length)} issues. You have got to be kidding me.`;
  const crash: AgentEvent | undefined = report.resumes[0];
  if (crash !== undefined) return panel("panic", timed(crash, "THE REPLACEMENT HAS CLOCKED IN"), little);
  const failed = withOutcome(report, "quarantined");
  if (failed.length > 0) return panel("panic", timed(failed[0], `${String(failed.length)} DOGHOUSED`), little);
  const refused = withOutcome(report, "refused");
  if (refused.length > 0) return panel("wary", timed(refused[0], `${String(refused.length)} REFUSED`), little);
  return panel("happy", "NOTHING BROKE", little);
}

function comic(report: NightReport): string {
  const started = report.notices.find((event) => event.action === "start run");
  const finished = report.notices.findLast((event) => event.action === "finish run");
  const first = report.entries[0]?.stepId ?? "S-01";
  return `<h2 class="rule">THE NIGHT IN THREE PANELS</h2><div class="comic" data-set="${panelSet(report)}">` +
    panel("happy", timed(started, "THE BIG BOSS HAS A PLAN"), `${first} · Alright, here's the plan. You're gonna love it. You're doing all the work.`) +
    middlePanel(report) +
    panel("tired", timed(finished, finished === undefined ? "SHIFT NOT OVER" : "HANDOVER & COFFEE"), report.wallet ?? "Clock out. We're done here.") +
    "</div>";
}

/** APPROVE only opens the PR: a person approves there. SNOOZE only dims the row on this page. */
function actions(entry: IssueEntry): string {
  const approve = entry.prUrl === null ? "" : `<a class="btn" href="${escapeHtml(entry.prUrl)}">APPROVE</a>`;
  return `<p class="actions">${approve}<label class="btn snooze"><input type="checkbox"> SNOOZE</label></p>`;
}

/** A short row, as in a handover note. The full account opens under Details. */
function row(report: NightReport, entry: IssueEntry, withActions: boolean): string {
  const cost = entry.costUsd === null ? "" : ` • COST: $${entry.costUsd.toFixed(3)}`;
  const file = entry.file === null ? "" : `FILE: ${escapeHtml(entry.file)} • `;
  const title = entry.file === null ? entry.ruleId : `${entry.file} · ${entry.ruleId}`;
  // Refused rows share one raw-event drawer at the foot of their card.
  const raw = entry.outcome === "refused" ? "" : rawSteps(entry.steps);
  return `<article class="entry ${entry.outcome}"><span class="step">${escapeHtml(entry.stepId)}</span><div>
<p class="title">${escapeHtml(title)}</p><p class="stamp">${stamps[entry.outcome]}</p>
<p class="links">${links(report, entry)}</p>${withActions ? actions(entry) : ""}
<details><summary>Details</summary><p>${escapeHtml(entry.edit ?? entry.summary)}</p>
${entry.edit === null ? "" : `<p>${escapeHtml(entry.summary)}</p>`}
<p class="quip">${escapeHtml(lines[entry.outcome])}</p>
<p class="facts">[${file}RULE: ${escapeHtml(entry.ruleId)} • STATUS: ${entry.outcome}${cost}]</p>${raw}</details></div></article>`;
}

function card(report: NightReport, kind: string, title: string, entries: readonly IssueEntry[], withActions = false): string {
  const body = entries.length === 0 ? "<p>None.</p>" : entries.map((entry) => row(report, entry, withActions)).join("\n");
  const refused = entries.filter((entry) => entry.outcome === "refused").flatMap((entry) => entry.steps);
  const scene = refused.length === 0 ? "" : `<div class="crime">${rawSteps(refused, "View the crime scene (raw events)")}</div>`;
  return `<section class="card ${kind}"><h2>${escapeHtml(title)} (${String(entries.length)})</h2>${body}${scene}</section>`;
}

/** Counts per verdict, and the Coffee Fund as the log last reported it. */
function statusStrip(report: NightReport): string {
  const count = (...outcomes: readonly Outcome[]): string => String(withOutcome(report, ...outcomes).length);
  const money = /\$(\d+\.\d+) of \$(\d+\.\d+) spent/.exec(report.wallet ?? "");
  let fund = "";
  if (money !== null) {
    const spent = money[1] ?? "0";
    const cap = money[2] ?? "0";
    const percent = Number(cap) > 0 ? Math.round((Number(spent) / Number(cap)) * 100) : 0;
    fund = `<p class="fund">COFFEE FUND <b>${String(percent)}% spent</b> · $${spent} of $${cap}<meter min="0" max="${cap}" value="${spent}"></meter></p>`;
  }
  const shift = report.downshift === null ? "" :
    `<p class="downshift">${escapeHtml(report.downshift.stepId)} · ${escapeHtml(report.downshift.change ?? "")} · ${clock(report.downshift.ts)}</p>`;
  return `<section class="box"><h2>MISSION STATUS</h2><p class="strip"><span>Fixed ${count("ready", "confirmed")}</span><span>Refused ${count("refused")}</span>` +
    `<span>Doghoused ${count("quarantined")}</span><span>Deferred ${count("deferred")}</span></p>${fund}${shift}</section>`;
}

/** The voicemail tape. Without audio it says so, and never shows a player that cannot play. */
function player(hasAudio: boolean): string {
  const body = hasAudio
    ? `<button type="button" class="play">▶ PLAY SHIFT HANDOVER</button><audio controls preload="metadata" src="report.mp3"></audio>`
    : "<p>No voicemail was recorded for this run.</p>";
  return `<section class="box player">${cassette}<div>${body}</div></section>`;
}

/** PRs still waiting for a person to approve them. */
function bossBar(report: NightReport, waiting: readonly IssueEntry[]): string {
  if (waiting.length === 0) return "";
  const items = waiting.map((e) => `<li><code>${escapeHtml(e.stepId)}</code> ${links(report, e)}</li>`).join("");
  const total = `${String(waiting.length)} ${waiting.length === 1 ? "PR" : "PRs"} awaiting approval`;
  return `<aside class="boss"><div><strong>GET THE BOSS — ${total}</strong> We need an adult in the room.<ul>${items}</ul></div></aside>`;
}

export function renderSitcom(report: NightReport, hasAudio = false): string {
  const needsYou = withOutcome(report, "ready").filter((e) => e.needsHuman);
  const did = withOutcome(report, "ready", "confirmed").filter((e) => !needsYou.includes(e));
  const rest = [...needsYou, ...withOutcome(report, "quarantined", "deferred", "unfinished")];
  const skipped = withOutcome(report, "skipped");
  const over = report.notices.some((event) => event.action === "finish run") ? "Handover ready" : "Shift not over";
  const crash = report.resumes.map((e) => `<div class="interlude">${escapeHtml(e.stepId)} · The Replacement has clocked in. ${escapeHtml(e.change ?? "")}</div>`).join("");
  const timeline = byStep(report.entries).map((e) => `<li><code>${escapeHtml(e.stepId)}</code> ${stamps[e.outcome]} — ${escapeHtml(e.edit ?? e.summary)}</li>`).join("");
  return `<h1>NIGHT SHIFT DEBRIEF</h1><p class="facts">${escapeHtml(episodeTitle(report))} // run ${escapeHtml(report.runId)} // ${over}</p>
<div class="top">${statusStrip(report)}${player(hasAudio)}</div>${crash}${comic(report)}
<div class="cards">${card(report, "fixed", "What I Fixed", did)}
${card(report, "untouched", "What I Wouldn't Touch", withOutcome(report, "refused"))}
${card(report, "yours", "Your Problem Now", rest, true)}</div>
${skipped.length === 0 ? "" : card(report, "handled", "Already handled", skipped)}
${bossBar(report, needsYou)}
<section><h2>Full timeline</h2><ol>${timeline}</ol></section>`;
}
