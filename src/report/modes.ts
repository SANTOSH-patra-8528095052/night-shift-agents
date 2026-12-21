import type { ModelRate, ModeName, Modes } from "../core/budget.js";
import { project, type ProjectedJob } from "../core/projection.js";
import { escapeHtml } from "./plain.js";

/** A queue to price: tonight's real one, or a labelled example. */
export interface Scenario {
  readonly note: string;
  readonly jobs: readonly ProjectedJob[];
}

export const nightNames = {
  real: "Tonight's real issues",
  small: "Example: small night",
  busy: "Example: busy night",
  big: "Example: big files",
  custom: "My own numbers"
} as const;
export type NightName = keyof typeof nightNames;

/** What the dropdowns are set to. */
export interface Choice {
  readonly night: NightName;
  readonly mode: ModeName;
  readonly hours: 0 | 6;
  readonly auto: number;
  readonly propose: number;
  readonly tokens: number;
  /** One model for everything, or empty to let each mode pick its own. */
  readonly model: string;
}

/** What Tirion says it can use. No provider means it could not say. */
export interface Offer {
  readonly provider: string | null;
  /** Each model with what tonight would cost on it, or its list price. */
  readonly models: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}

const modeTitles: Readonly<Record<ModeName, string>> = {
  thrifty: "Thrifty (token saver)",
  balanced: "Balanced",
  overdrive: "Overdrive"
};

export function exampleJobs(auto: number, propose: number, fileTokens: number): readonly ProjectedJob[] {
  const make = (bucket: ProjectedJob["bucket"], length: number): ProjectedJob[] => Array.from({ length }, () => ({ bucket, fileTokens }));
  return [...make("AUTO", auto), ...make("PROPOSE", propose)];
}

function select(label: string, name: string, chosen: string, choices: Readonly<Record<string, string>>): string {
  const options = Object.entries(choices)
    .map(([value, text]) => `<option value="${escapeHtml(value)}"${value === chosen ? " selected" : ""}>${escapeHtml(text)}</option>`)
    .join("");
  return `<label>${label}<select name="${name}">${options}</select></label>`;
}

function numberBox(label: string, name: string, value: number): string {
  return `<label>${label}<input type="number" name="${name}" min="0" value="${String(value)}"></label>`;
}

function picker(choice: Choice, offer: Offer): string {
  const own = choice.night === "custom"
    ? numberBox("AUTO issues", "auto", choice.auto) + numberBox("PROPOSE issues", "propose", choice.propose) +
      numberBox("Tokens per file", "tokens", choice.tokens) + "<button>Update</button>"
    : "<noscript><button>Update</button></noscript>";
  const models: Record<string, string> = { "": "Set by mode" };
  for (const { id, label } of offer.models) models[id] = label;
  const source = offer.provider === null
    ? "Tirion's models could not be read; using config/night.json."
    : `Models listed by Tirion for ${offer.provider}. Costs use catalog prices; a subscription plan may not bill per token.`;
  return `<form class="pick" method="get" action="/">${select("Issues", "night", choice.night, nightNames)}
${select("Model", "model", choice.model, models)}
${select("Mode", "mode", choice.mode, modeTitles)}
${select("Length", "hours", String(choice.hours), { "0": "One pass", "6": "6 hours" })}${own}</form>
<p class="note">${escapeHtml(source)}</p>`;
}

/** All three modes side by side, so what a change of mode does is seen at once. */
function compare(choice: Choice, scenario: Scenario, modes: Modes, rates: Readonly<Record<string, ModelRate>>): string {
  const names: readonly ModeName[] = ["thrifty", "balanced", "overdrive"];
  const items = names.map((mode) => {
    const text = `${modeTitles[mode]} $${project(scenario.jobs, mode, modes, rates).costUsd.toFixed(2)}`;
    return mode === choice.mode ? `<b>${text}</b>` : text;
  });
  return `<p class="note">${items.join(" · ")}</p>`;
}

/** Why a figure may be zero, or stay put when a dropdown changes. */
function reasons(choice: Choice, scenario: Scenario, modes: Modes): string {
  const { propose, capUsd } = modes[choice.mode];
  const list: string[] = [];
  if (!propose && scenario.jobs.some((job) => job.bucket === "PROPOSE")) list.push("Thrifty leaves logic changes for another night.");
  if (choice.hours > 0) {
    list.push(`The same issues cost the same over ${String(choice.hours)} hours; new ones can take the run up to the $${capUsd.toFixed(2)} cap.`);
  }
  if (choice.model !== "") list.push("With one model chosen, a fix costs the same in every mode; tries and cap differ.");
  return list.map((reason) => `<p>${reason}</p>`).join("");
}

function estimate(choice: Choice, scenario: Scenario, modes: Modes, rates: Readonly<Record<string, ModelRate>>): string {
  const config = modes[choice.mode];
  const result = project(scenario.jobs, choice.mode, modes, rates);
  const facts = [
    `Budget cap: $${config.capUsd.toFixed(2)}`,
    `AUTO model: ${config.models.AUTO}`,
    config.propose ? `PROPOSE model: ${config.models.PROPOSE}` : "PROPOSE issues wait for another night",
    `Tries per issue: ${String(config.strikes)}`,
    `Largest file: ${config.maxFileTokens.toLocaleString("en-US")} tokens`,
    "Costs are estimates from the rates in config/night.json, not bills"
  ];
  return `<section class="box"><p class="cost">$${result.costUsd.toFixed(2)} <span>estimated, at most $${(choice.hours > 0 ? config.capUsd : result.worstUsd).toFixed(2)}</span></p>
${compare(choice, scenario, modes, rates)}
<p>${String(result.attempted)} to fix · ${String(result.deferred)} deferred${result.downshifted ? " · downshifts at 80%" : ""}</p>
${reasons(choice, scenario, modes)}
<p class="note">${escapeHtml(scenario.note)}</p>
<details><summary>Mode settings</summary><ul>${facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join("")}</ul></details></section>`;
}

/** The start button, with the terminal command that does the same thing beneath it. */
function startForm(choice: Choice, token: string): string {
  const model = choice.model === "" ? "" : ` --model ${choice.model}`;
  const flags = choice.hours === 0 ? model : `${model} --hours ${String(choice.hours)} --every 30`;
  return `<form class="start" method="post" action="/start"><input type="hidden" name="token" value="${escapeHtml(token)}">
<input type="hidden" name="model" value="${escapeHtml(choice.model)}"><input type="hidden" name="mode" value="${choice.mode}"><input type="hidden" name="hours" value="${String(choice.hours)}">
<button>Start</button> <label class="tick"><input type="checkbox" required> It may open pull requests and spend money</label></form>
<pre>npm run night -- --mode ${choice.mode}${escapeHtml(flags)}</pre>`;
}

const style = `body{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:0 auto;padding:2rem 1.25rem;background:light-dark(#f8fafc,#0f172a);color:light-dark(#1e293b,#e2e8f0)}
h1{margin:0 0 1.5rem}.pick{display:flex;flex-wrap:wrap;gap:1rem;align-items:end}.pick label{display:flex;flex-direction:column;flex:1;min-width:10rem;font-weight:bold}
select,input[type=number]{font:inherit;padding:.4rem;border-radius:8px}
.box{border:1px solid #64748b;border-radius:12px;padding:.5rem 1.25rem;margin:1.25rem 0;background:light-dark(#fff,#1e293b)}
.box p{margin:.25rem 0}.cost{font-size:2.2rem;font-weight:bold}.cost span,.note{font-size:.9rem;font-weight:normal;color:light-dark(#526077,#9fb0c8)}
summary{cursor:pointer}.start{display:flex;flex-wrap:wrap;gap:1rem;align-items:center}
button{font:bold 1rem system-ui,sans-serif;padding:.5rem 1.5rem;border-radius:8px;border:0;background:#2563eb;color:#fff;cursor:pointer}
pre{background:light-dark(#e2e8f0,#1e293b);padding:.6rem .8rem;border-radius:8px;white-space:pre-wrap;user-select:all}
iframe{width:100%;height:16rem;border:1px solid #64748b;border-radius:12px}`;

/** The page's only script: a changed dropdown reloads the page with that choice. */
const reload = `<script type="module">
for (const list of document.querySelectorAll(".pick select")) list.addEventListener("change", () => list.form.submit());
</script>`;

export function modesPage(
  choice: Choice,
  scenario: Scenario,
  modes: Modes,
  rates: Readonly<Record<string, ModelRate>>,
  token: string,
  offer: Offer
): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Night Shift</title><style>${style}</style></head><body><main><h1>Night Shift</h1>
${picker(choice, offer)}
${estimate(choice, scenario, modes, rates)}
${startForm(choice, token)}
<iframe src="/status" title="Run status"></iframe></main>${reload}</body></html>
`;
}

export interface Status {
  readonly running: boolean;
  /** The newest run that has a report, or null. */
  readonly reportId: string | null;
  readonly log: string;
}

/** Reloads itself while a run works, inside its own frame, so the choices above are kept. */
export function statusPage(status: Status, token: string): string {
  const stop = status.running
    ? `<form method="post" action="/stop" target="_top"><input type="hidden" name="token" value="${escapeHtml(token)}"><button>Stop the run</button></form>`
    : "";
  const report = status.reportId === null ? "" :
    `<p><a href="/report/${escapeHtml(status.reportId)}/report.html" target="_blank" rel="noopener">Open the last report (run ${escapeHtml(status.reportId)})</a></p>`;
  const refresh = status.running ? `<meta http-equiv="refresh" content="5">` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">${refresh}<title>Run status</title>
<style>body{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif;background:light-dark(#fff,#1e293b);color:light-dark(#1e293b,#e2e8f0);padding:0 .75rem}
a{color:light-dark(#1d4ed8,#7dd3fc)}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:.875rem}</style></head>
<body><p><b>${status.running ? "Running…" : "Idle"}</b></p>${stop}${report}<pre>${escapeHtml(status.log)}</pre></body></html>
`;
}
