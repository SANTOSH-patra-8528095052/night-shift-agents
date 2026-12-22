import { readFile } from "node:fs/promises";
import path from "node:path";

import { runCommand, type CommandRunner } from "../worker/process.js";

const branch = "gh-pages";
const published: ReadonlyArray<readonly [from: string, to: string]> = [["report.html", "index.html"], ["report.mp3", "report.mp3"]];

/** The constant address of the latest report: https://owner.github.io/name/ */
export function liveUrl(repository: string): string {
  const [owner = "", name = ""] = repository.split("/");
  return `https://${owner.toLowerCase()}.github.io/${name}/`;
}

/** True when the address answers with a page. Pages can take a few minutes to build, so ask a few times. */
export async function isReachable(
  url: string,
  get: (url: string) => Promise<{ ok: boolean }> = fetch,
  tries = 3,
  waitMs = 20_000
): Promise<boolean> {
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      if ((await get(url)).ok) return true;
    } catch {
      // Not reachable yet; try again.
    }
    if (attempt < tries) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return false;
}

/**
 * Publishes the report and returns its live address only when that address really opens, so a
 * message never carries a dead link. Says what happened; returns undefined when it is not shared.
 */
export async function shareLive(
  gh: string,
  repository: string | undefined,
  runDir: string,
  say: (text: string) => void,
  run: CommandRunner = runCommand,
  check: (url: string) => Promise<boolean> = isReachable
): Promise<string | undefined> {
  if (repository === undefined) return undefined;
  const published = await publishLatest(gh, repository, runDir, run);
  if (!published.ok) {
    say(`Live report not shared: ${published.reason}`);
    return undefined;
  }
  if (!(await check(published.url))) {
    say("Live report not shared: the page does not open yet (is GitHub Pages enabled?)");
    return undefined;
  }
  say(`Live report: ${published.url}`);
  return published.url;
}

/**
 * Puts the latest report on the gh-pages branch of the project's own repository, replacing the one
 * before it. Earlier reports stay in runs/ and behind the local link. Returns the live address, or
 * a reason it could not be published.
 */
export async function publishLatest(
  gh: string,
  repository: string,
  runDir: string,
  run: CommandRunner = runCommand
): Promise<{ readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string }> {
  const api = (args: readonly string[], body?: unknown): ReturnType<CommandRunner> =>
    run({ executable: gh, args: ["api", ...args], cwd: runDir, timeoutMs: 60_000, ...(body === undefined ? {} : { input: JSON.stringify(body) }) });
  const repo = `repos/${repository}`;

  if ((await api([`${repo}/branches/${branch}`])).status !== "ok") {
    const main = await api([`${repo}/git/ref/heads/main`, "--jq", ".object.sha"]);
    if (main.status !== "ok") return { ok: false, reason: "could not read main" };
    const made = await api(["-X", "POST", `${repo}/git/refs`, "--input", "-"], { ref: `refs/heads/${branch}`, sha: main.stdout.trim() });
    if (made.status !== "ok") return { ok: false, reason: `could not create ${branch}` };
  }
  for (const [from, to] of published) {
    let content: Buffer;
    try {
      content = await readFile(path.join(runDir, from));
    } catch {
      continue;
    }
    const old = await api([`${repo}/contents/${to}?ref=${branch}`, "--jq", ".sha"]);
    const sha = old.status === "ok" ? old.stdout.trim() : undefined;
    const put = await api(["-X", "PUT", `${repo}/contents/${to}`, "--input", "-"], {
      message: `Report ${path.basename(runDir)}`, branch, content: content.toString("base64"), ...(sha ? { sha } : {})
    });
    if (put.status !== "ok") return { ok: false, reason: `could not write ${to}` };
  }
  // Turning Pages on is allowed to fail: it already is on after the first time.
  await api(["-X", "POST", `${repo}/pages`, "--input", "-"], { source: { branch, path: "/" } });
  return { ok: true, url: liveUrl(repository) };
}
