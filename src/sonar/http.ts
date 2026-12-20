const REQUEST_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 4;
const INITIAL_BACKOFF_MS = 2_000;
const MAX_RETRY_AFTER_MS = 300_000;

export type Query = Readonly<Record<string, string | number | undefined>>;
export type GetJson = (path: string, query: Query) => Promise<unknown>;

/** An HTTP error answer. `detail` is Sonar's own explanation, if it gave one. */
export class SonarHttpError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`Sonar request failed with status ${String(status)}${detail === "" ? "" : `: ${detail}`}`);
    this.name = "SonarHttpError";
    this.status = status;
    this.detail = detail;
  }
}

type Outcome =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "fail"; readonly error: Error }
  | { readonly kind: "retry"; readonly error: Error; readonly retryAfterMs: number };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildUrl(baseUrl: string, path: string, query: Query): string {
  let base = baseUrl;
  while (base.endsWith("/")) base = base.slice(0, -1);

  const url = new URL(base + path);
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  return url.toString();
}

function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    throw new Error("Invalid Sonar response: body is not valid JSON");
  }
}

function errorDetail(text: string, token: string): string {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return "";
  }
  if (!isRecord(body) || !Array.isArray(body.errors)) return "";

  const messages: string[] = [];
  for (const entry of body.errors) {
    if (isRecord(entry) && typeof entry.msg === "string") messages.push(entry.msg);
  }
  const detail = messages.join("; ");
  return token === "" ? detail : detail.replaceAll(token, "[hidden]");
}

/** Reads Retry-After, which is either a number of seconds or a date. */
function retryAfterMs(header: string | null): number {
  if (header === null) return 0;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;

  const date = Date.parse(value);
  return Number.isNaN(date) ? 0 : Math.max(0, date - Date.now());
}

function failedResponse(response: Response, text: string, token: string): Outcome {
  const error = new SonarHttpError(response.status, errorDetail(text, token));
  if (response.status !== 429 && response.status < 500) return { kind: "fail", error };

  const wait = retryAfterMs(response.headers.get("Retry-After"));
  if (wait <= MAX_RETRY_AFTER_MS) return { kind: "retry", error, retryAfterMs: wait };

  const seconds = String(Math.ceil(wait / 1000));
  return { kind: "fail", error: new Error(`${error.message}; Sonar asked to wait ${seconds} seconds`) };
}

/** Names the failure without the original error, whose text can hold the token. */
function connectionError(timedOut: boolean): Error {
  return new Error(
    timedOut
      ? `Sonar request timed out after ${String(REQUEST_TIMEOUT_MS)} ms`
      : "Sonar request failed: network error"
  );
}

/** An empty token means anonymous access, which public projects allow. */
async function requestOnce(url: string, token: string): Promise<Outcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        ...(token === "" ? {} : { Authorization: `Bearer ${token}` })
      },
      signal: controller.signal
    });
    const text = await response.text();
    return response.ok ? { kind: "ok", text } : failedResponse(response, text, token);
  } catch {
    return { kind: "retry", error: connectionError(controller.signal.aborted), retryAfterMs: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function requestText(url: string, token: string): Promise<string> {
  let backoffMs = INITIAL_BACKOFF_MS;

  for (let attempt = 1; ; attempt++) {
    const outcome = await requestOnce(url, token);
    if (outcome.kind === "ok") return outcome.text;
    if (outcome.kind === "fail" || attempt === MAX_ATTEMPTS) throw outcome.error;

    await sleep(Math.max(backoffMs, outcome.retryAfterMs));
    backoffMs *= 2;
  }
}

/** Pass null as the token for anonymous reads of a public project. */
export function createGetJson(baseUrl: string, token: string | null): GetJson {
  if (token !== null && !/^[\x21-\x7e]+$/.test(token)) {
    throw new Error("Sonar token is empty or has invalid characters");
  }
  const bearer = token ?? "";
  return async (path, query) => parseJson(await requestText(buildUrl(baseUrl, path, query), bearer));
}
