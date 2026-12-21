import type { ModelRate, ModeName, Modes } from "../core/budget.js";
import { project, type ProjectedJob } from "../core/projection.js";
import { escapeHtml } from "./plain.js";

/** A queue to price: tonight's real one, or a labelled example. */
export interface Scenario {
  readonly name: string;
  readonly note: string;
  readonly jobs: readonly ProjectedJob[];
}

export const modeNames: readonly ModeName[] = ["thrifty", "balanced", "overdrive"];
const titles: Readonly<Record<ModeName, string>> = {
  thrifty: "Thrifty (token saver)",
  balanced: "Balanced (default)",
  overdrive: "Overdrive"
};

export function exampleJobs(auto: number, propose: number, fileTokens: number): readonly ProjectedJob[] {
  const make = (bucket: ProjectedJob["bucket"], length: number): ProjectedJob[] => Array.from({ length }, () => ({ bucket, fileTokens }));
  return [...make("AUTO", auto), ...make("PROPOSE", propose)];
}

function card(mode: ModeName, scenario: Scenario, modes: Modes, rates: Readonly<Record<string, ModelRate>>): string {
  const config = modes[mode];
  const result = project(scenario.jobs, mode, modes, rates);
  const facts = [
    `Budget cap: $${config.capUsd.toFixed(2)}`,
    `AUTO model: ${config.models.AUTO}`,
    config.propose ? `PROPOSE model: ${config.models.PROPOSE}` : "PROPOSE issues wait for another night",
    `Tries per issue: ${String(config.strikes)}`,
    `Largest file: ${config.maxFileTokens.toLocaleString("en-US")} tokens`
  ];
  return `<section class="card ${mode}"><h2><label for="m-${mode}">${titles[mode]}</label></h2>
<p class="cost">$${result.costUsd.toFixed(2)}</p><p>projected, up to $${result.worstUsd.toFixed(2)} if every try is used</p>
<p><b>${String(result.attempted)}</b> attempted · <b>${String(result.deferred)}</b> deferred${result.downshifted ? " · downshifts at 80%" : ""}</p>
<ul>${facts.map((fact) => `<li>${escapeHtml(fact)}</li>`).join("")}</ul></section>`;
}

/** A button with the terminal command that does the same thing beneath it. */
function startForm(mode: ModeName, hours: 0 | 6, label: string, token: string): string {
  const flags = hours === 0 ? "" : ` --hours ${String(hours)} --every 30`;
  return `<div class="action"><form method="post" action="/start"><input type="hidden" name="token" value="${escapeHtml(token)}">
<input type="hidden" name="mode" value="${mode}"><input type="hidden" name="hours" value="${String(hours)}">
<button>${label}</button> <label><input type="checkbox" required> It may open pull requests and spend money</label></form>
<p>Same thing in a terminal:</p><pre>npm run night -- --mode ${mode}${flags}</pre></div>`;
}

function controls(mode: ModeName, token: string): string {
  return `<div class="run ${mode}">${startForm(mode, 0, "Start one pass", token)}${startForm(mode, 6, "Start 6-hour run", token)}</div>`;
}

function launcher(token: string): string {
  const picker = modeNames.map((mode) => `<label for="m-${mode}">${titles[mode]}</label>`).join("");
  return `<section class="launch"><div class="picker"><h2>Mode to run</h2>${picker}</div>${modeNames.map((mode) => controls(mode, token)).join("")}</section>
<p>The commands run from the project folder. In a terminal, Ctrl+C stops a run.</p>`;
}

const style = `body{color-scheme:light dark;font:16px/1.4 system-ui,sans-serif;max-width:80rem;margin:0 auto;padding:1.25rem 1.5rem;background:light-dark(#f8fafc,#0f172a);color:light-dark(#1e293b,#e2e8f0)}
.pick{position:absolute;opacity:0}label{cursor:pointer}h1{margin:0 0 .5rem}h2{font-size:1.15rem;margin:.6rem 0 0}
.tabs{display:flex;flex-wrap:wrap;gap:.5rem}.tabs label{border:1px solid #64748b;border-radius:2rem;padding:.25rem 1rem;font-weight:bold}
.view,.run{display:none}.launch{display:flex;flex-wrap:wrap;gap:1.5rem;margin:1rem 0}
.picker{display:flex;flex-direction:column;gap:.5rem}.picker h2{margin:0}.picker label{border:1px solid #64748b;border-radius:8px;padding:.4rem 1rem;font-weight:bold}
.run{flex:1;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(22rem,1fr))}pre{background:light-dark(#e2e8f0,#1e293b);padding:.6rem .8rem;border-radius:8px;white-space:pre-wrap;user-select:all;margin:0}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:1rem}
.card{border:2px solid #64748b;border-radius:12px;padding:.25rem 1.1rem;background:light-dark(#fff,#1e293b)}
.card p{margin:.3rem 0}.cost{font-size:2.4rem;font-weight:bold}ul{padding-left:1.1rem}
form{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;margin:.6rem 0}
button{font:bold 1rem system-ui,sans-serif;padding:.4rem 1.1rem;border-radius:8px;border:0;background:#2563eb;color:#fff;cursor:pointer}
input[type=number]{width:7rem;font:inherit}iframe{width:100%;height:20rem;border:2px solid #64748b;border-radius:12px}
@media(max-width:52rem){.cards{grid-template-columns:1fr}}`;

/** Choices are radio buttons and actions are plain forms, so the page needs no script. */
export function modesPage(
  scenarios: readonly Scenario[],
  modes: Modes,
  rates: Readonly<Record<string, ModelRate>>,
  token: string
): string {
  const radio = (name: string, id: string, on: boolean): string => `<input class="pick" type="radio" name="${name}" id="${id}"${on ? " checked" : ""}>`;
  // A scenario the visitor just typed in is the one to show.
  const shown = scenarios.findIndex((scenario) => scenario.name === "Yours");
  const inputs = scenarios.map((_, i) => radio("s", `s${String(i)}`, i === Math.max(0, shown))).join("") +
    modeNames.map((mode) => radio("m", `m-${mode}`, mode === "balanced")).join("");
  const tabs = scenarios.map((scenario, i) => `<label for="s${String(i)}">${escapeHtml(scenario.name)}</label>`).join("");
  const views = scenarios.map((scenario, i) =>
    `<div class="view v${String(i)}"><p>${escapeHtml(scenario.note)}</p><div class="cards">${modeNames.map((mode) => card(mode, scenario, modes, rates)).join("")}</div></div>`
  ).join("");
  const rules = scenarios.map((_, i) =>
    `#s${String(i)}:checked~main .v${String(i)}{display:block}#s${String(i)}:checked~main [for=s${String(i)}]{background:#2563eb;color:#fff}`
  ).join("") + modeNames.map((mode) =>
    `#m-${mode}:checked~main .card.${mode}{border-color:#2563eb;box-shadow:0 0 0 3px #2563eb}#m-${mode}:checked~main .run.${mode}{display:grid}#m-${mode}:checked~main .picker [for=m-${mode}]{background:#2563eb;color:#fff}`
  ).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Night Shift control</title><style>${style}
${rules}</style></head><body>${inputs}<main><h1>Night Shift control</h1>
<p>Pick a kind of night, then click a mode's name. Costs are estimates from the rates in config/night.json, not bills.</p>
<div class="tabs">${tabs}</div>${views}
<form method="get" action="/">Your own numbers: <label>AUTO <input type="number" name="auto" min="0" max="1000" value="5"></label>
<label>PROPOSE <input type="number" name="propose" min="0" max="1000" value="2"></label>
<label>Tokens per file <input type="number" name="tokens" min="0" value="3000"></label><button>Price it</button></form>
${launcher(token)}
<iframe src="/status" title="Run status"></iframe></main></body></html>
`;
}

/** Reloads itself, inside its own frame, so choices on the main page are kept. */
export function statusPage(running: boolean, log: string, token: string): string {
  const stop = running
    ? `<form method="post" action="/stop" target="_top"><input type="hidden" name="token" value="${escapeHtml(token)}"><button>Stop the run</button></form>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="5"><title>Run status</title>
<style>body{color-scheme:light dark;font:16px/1.4 system-ui,sans-serif;background:light-dark(#fff,#111827);color:light-dark(#1e293b,#e2e8f0)}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style></head>
<body><b>${running ? "A run is working" : "No run started from this page is working"}</b>${stop}<pre>${escapeHtml(log)}</pre></body></html>
`;
}
