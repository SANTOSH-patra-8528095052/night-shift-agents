import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { isModeName, type ModelRate, type Modes } from "../core/budget.js";
import { exampleJobs, modesPage, statusPage, type Scenario } from "../report/modes.js";
import type { Runner } from "./runner.js";

export interface UiOptions {
  readonly modes: Modes;
  readonly rates: Readonly<Record<string, ModelRate>>;
  readonly runner: Runner;
  /** Tonight's real queue. */
  readonly openScenario: () => Promise<Scenario>;
  /** The latest lines of the current run's event log. */
  readonly recent: () => Promise<string>;
}

function example(name: string, auto: number, propose: number, fileTokens: number): Scenario {
  const note = `Example, not real issues: ${String(auto)} AUTO and ${String(propose)} PROPOSE, files of ${String(fileTokens)} tokens.`;
  return { name, note, jobs: exampleJobs(auto, propose, fileTokens) };
}

function whole(text: string | null, most: number): number {
  const value = Math.floor(Number(text ?? "0"));
  return Number.isFinite(value) ? Math.min(most, Math.max(0, value)) : 0;
}

async function scenarios(options: UiOptions, query: URLSearchParams): Promise<readonly Scenario[]> {
  let real: Scenario;
  try {
    real = await options.openScenario();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    real = { name: "Tonight's real issues", note: `Could not read them: ${reason}`, jobs: [] };
  }
  const list = [real, example("Small night", 4, 2, 2000), example("Busy night", 30, 15, 2000), example("Big files", 2, 4, 10_000)];
  if (query.has("auto")) {
    list.push(example("Yours", whole(query.get("auto"), 1000), whole(query.get("propose"), 1000), whole(query.get("tokens"), 1_000_000)));
  }
  return list;
}

async function readForm(request: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of request) {
    body += String(chunk);
    if (body.length > 2000) throw new Error("The form is too large");
  }
  return new URLSearchParams(body);
}

function reply(response: ServerResponse, status: number, text: string, type = "text/html"): void {
  response.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
  response.end(text);
}

function refuse(response: ServerResponse, status: number, text: string): void {
  reply(response, status, text, "text/plain");
}

/** Does what a button asked. Only fixed modes and durations ever reach the runner. */
function act(options: UiOptions, path: string, form: URLSearchParams, response: ServerResponse): void {
  if (path === "/stop") {
    options.runner.stop();
  } else {
    const mode = form.get("mode");
    const hours = form.get("hours");
    if (path !== "/start" || !isModeName(mode) || (hours !== "0" && hours !== "6")) {
      refuse(response, 400, "Bad request");
      return;
    }
    if (!options.runner.start(mode, hours === "6" ? 6 : 0)) {
      refuse(response, 409, "A run is already working");
      return;
    }
  }
  response.writeHead(303, { location: "/" });
  response.end();
}

async function show(options: UiOptions, url: URL, token: string, response: ServerResponse): Promise<void> {
  if (url.pathname === "/status") {
    const log = `${options.runner.output()}\n${await options.recent()}`;
    reply(response, 200, statusPage(options.runner.running(), log, token));
  } else if (url.pathname === "/") {
    reply(response, 200, modesPage(await scenarios(options, url.searchParams), options.modes, options.rates, token));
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
      reply(response, 500, "The page could not be built", "text/plain");
    });
  });
}
