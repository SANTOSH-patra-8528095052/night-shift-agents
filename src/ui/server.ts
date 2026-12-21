import { randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";

import { isModeName, type ModelRate, type Modes } from "../core/budget.js";
import { exampleJobs, modesPage, nightNames, statusPage, type Choice, type NightName, type Scenario } from "../report/modes.js";
import type { Runner } from "./runner.js";

export interface LatestRun {
  /** The newest run that has a report, or null. */
  readonly reportId: string | null;
  /** The last lines of the current run's event log. */
  readonly log: string;
}

export interface UiOptions {
  readonly modes: Modes;
  readonly rates: Readonly<Record<string, ModelRate>>;
  readonly runner: Runner;
  /** Tonight's real queue. */
  readonly openScenario: () => Promise<Scenario>;
  readonly latest: () => Promise<LatestRun>;
  /** The runs/ folder, for serving reports. */
  readonly runsDir: string;
}

const examples = { small: [4, 2, 2000], busy: [30, 15, 2000], big: [2, 4, 10_000] } as const;
const reportFiles: Readonly<Record<string, string>> = { "report.html": "text/html; charset=utf-8", "report.mp3": "audio/mpeg" };

function whole(text: string, most: number): number {
  const value = Math.floor(Number(text));
  return Number.isFinite(value) ? Math.min(most, Math.max(0, value)) : 0;
}

function isNight(value: string): value is NightName {
  return Object.hasOwn(nightNames, value);
}

function readChoice(query: URLSearchParams): Choice {
  const night = query.get("night") ?? "real";
  const mode = query.get("mode");
  return {
    night: isNight(night) ? night : "real",
    mode: isModeName(mode) ? mode : "balanced",
    hours: query.get("hours") === "6" ? 6 : 0,
    auto: whole(query.get("auto") ?? "5", 1000),
    propose: whole(query.get("propose") ?? "2", 1000),
    tokens: whole(query.get("tokens") ?? "3000", 1_000_000)
  };
}

function example(auto: number, propose: number, fileTokens: number): Scenario {
  const note = `Not real issues: ${String(auto)} AUTO and ${String(propose)} PROPOSE, files of ${String(fileTokens)} tokens.`;
  return { note, jobs: exampleJobs(auto, propose, fileTokens) };
}

async function scenarioFor(options: UiOptions, choice: Choice): Promise<Scenario> {
  if (choice.night === "custom") return example(choice.auto, choice.propose, choice.tokens);
  if (choice.night !== "real") {
    const [auto, propose, fileTokens] = examples[choice.night];
    return example(auto, propose, fileTokens);
  }
  try {
    return await options.openScenario();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { note: `Could not read them: ${reason}`, jobs: [] };
  }
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 2000) throw new Error("The form is too large");
  }
  return new URLSearchParams(body);
}

function reply(response: ServerResponse, status: number, body: string | Buffer, type = "text/html; charset=utf-8"): void {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(body);
}

function refuse(response: ServerResponse, status: number, text: string): void {
  reply(response, status, text, "text/plain; charset=utf-8");
}

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(303, { location });
  response.end();
}

/** Does what a button asked. Only fixed modes and durations ever reach the runner. */
function act(options: UiOptions, route: string, form: URLSearchParams, response: ServerResponse): void {
  if (route === "/stop") {
    options.runner.stop();
    redirect(response, "/");
    return;
  }
  const mode = form.get("mode");
  const hours = form.get("hours");
  if (route !== "/start" || !isModeName(mode) || (hours !== "0" && hours !== "6")) refuse(response, 400, "Bad request");
  else if (!options.runner.start(mode, hours === "6" ? 6 : 0)) refuse(response, 409, "A run is already working");
  else redirect(response, `/?mode=${mode}&hours=${hours}`);
}

/** Both names are matched against what is on disk or listed here; the address never builds a path. */
async function showReport(options: UiOptions, route: string, response: ServerResponse): Promise<void> {
  const [, , wantedRun, wantedFile] = route.split("/");
  const run = (await readdir(options.runsDir)).find((name) => name === wantedRun);
  const file = Object.keys(reportFiles).find((name) => name === wantedFile);
  if (run === undefined || file === undefined) {
    refuse(response, 404, "Not found");
    return;
  }
  reply(response, 200, await readFile(path.join(options.runsDir, run, file)), reportFiles[file]);
}

async function show(options: UiOptions, url: URL, token: string, response: ServerResponse): Promise<void> {
  if (url.pathname === "/status") {
    const { reportId, log } = await options.latest();
    const output = options.runner.output().trimEnd().split("\n").slice(-3).join("\n");
    reply(response, 200, statusPage({ running: options.runner.running(), reportId, log: `${log}\n${output}`.trim() }, token));
  } else if (url.pathname.startsWith("/report/")) {
    await showReport(options, url.pathname, response);
  } else if (url.pathname === "/") {
    const choice = readChoice(url.searchParams);
    reply(response, 200, modesPage(choice, await scenarioFor(options, choice), options.modes, options.rates, token));
  } else {
    refuse(response, 404, "Not found");
  }
}

/**
 * The control page. A button here can spend money, so a request must name this computer
 * (no other site's address pointed at it) and an action must carry the page's own token.
 */
export function createUiServer(options: UiOptions): Server {
  const token = randomBytes(24).toString("hex");
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const port = String(request.socket.localPort);
    const host = request.headers.host;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
      refuse(response, 403, "Forbidden");
      return;
    }
    const url = new URL(request.url ?? "/", "https://ui.invalid");
    if (request.method !== "POST") {
      await show(options, url, token, response);
      return;
    }
    const form = await readForm(request);
    if (form.get("token") === token) act(options, url.pathname, form, response);
    else refuse(response, 403, "Forbidden");
  };
  return createServer((request, response) => {
    handle(request, response).catch(() => {
      refuse(response, 500, "The page could not be built");
    });
  });
}
