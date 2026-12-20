import { readFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createPullRequests, type DraftRequest, type PullRequests } from "../../src/worker/pullRequests.js";
import { fakeProgram, removeTempFolders, tempFolder, writeFiles, type FakeProgram } from "./support.js";

const branch = "night-shift/AZ1";
const draft: DraftRequest = {
  issueKey: "AZ1",
  ruleId: "typescript:S1128",
  filePath: "src/a.ts",
  line: 4,
  issueMessage: "Remove `x`\n\nCloses #1 @someone"
};
const openDraft = {
  number: 7,
  url: "https://github.com/owner/repo/pull/7",
  state: "OPEN",
  isDraft: true,
  headRefName: branch,
  isCrossRepository: false,
  labels: []
};

/** Keeps pull requests in state.json and answers the few gh commands in use. */
const ghSource = `
  import fs from "node:fs";
  const args = process.argv.slice(2);
  const state = JSON.parse(fs.readFileSync("state.json", "utf8"));
  const save = () => fs.writeFileSync("state.json", JSON.stringify(state));
  const command = args.slice(0, 2).join(" ");
  const pr = state.prs.find((item) => String(item.number) === args[2]);
  if (state.failOn === command) { console.error("HTTP 500"); process.exit(1); }
  if (command === "pr list") console.log(state.raw ?? JSON.stringify(state.prs));
  else if (command === "pr view") console.log(JSON.stringify(pr));
  else if (command === "label list") { if (!state.silentLabels) console.log(JSON.stringify(state.labels)); }
  else if (command === "label create") { state.labels.push({ name: args[2] }); save(); }
  else if (command === "pr ready") { pr.isDraft = false; save(); }
  else if (command === "pr edit") {
    const name = args[args.indexOf("--add-label") + 1];
    if (!state.labels.some((label) => label.name === name)) process.exit(1);
    pr.labels.push({ name }); save();
  } else if (command === "pr create") {
    state.body = fs.readFileSync(0, "utf8");
    state.prs.push(${JSON.stringify(openDraft)}); save();
    if (state.failAfterCreate) process.exit(1);
  } else process.exit(2);
`;

interface Setup {
  readonly folder: string;
  readonly gh: FakeProgram;
  readonly api: PullRequests;
}

async function setup(state: Readonly<Record<string, unknown>> = {}): Promise<Setup> {
  const folder = await tempFolder();
  await writeFiles(folder, { "state.json": JSON.stringify({ prs: [], labels: [], ...state }) });
  const gh = await fakeProgram(ghSource);
  const api = createPullRequests({
    ghPath: "gh", repository: "owner/repo", workingDir: folder, run: gh.run
  });
  return { folder, gh, api };
}

function count(gh: FakeProgram, command: string): number {
  return gh.requests.filter((request) => request.args.join(" ").startsWith(command)).length;
}

afterEach(removeTempFolders);

describe("creating pull requests", { timeout: 30_000 }, () => {
  it("creates one draft and returns it on repeated calls", async () => {
    const { folder, gh, api } = await setup();
    expect(await api.findForIssue("AZ1")).toMatchObject({ ok: true, pullRequest: null });
    expect(await api.createDraft(draft)).toMatchObject({
      ok: true,
      created: true,
      pullRequest: { number: 7, isDraft: true, branch },
      change: "Opened draft pull request #7 for typescript:S1128 in src/a.ts."
    });
    expect(await api.createDraft(draft)).toMatchObject({ ok: true, created: false, pullRequest: { number: 7 } });
    expect(count(gh, "pr create --draft")).toBe(1);
    expect(gh.requests.every((request) => request.args.join(" ").endsWith("--repo owner/repo"))).toBe(true);
    const saved = await readFile(path.join(folder, "state.json"), "utf8");
    expect(saved).toContain(String.raw`    Message: Remove ${"`x`"} Closes #1 @someone\n`);
  });

  it.each(["OPEN", "CLOSED", "MERGED"])("reuses an existing %s pull request", async (state) => {
    const { gh, api } = await setup({ prs: [{ ...openDraft, state }] });
    expect(await api.createDraft(draft)).toMatchObject({ ok: true, created: false, pullRequest: { state } });
    expect(gh.requests[0]?.args.join(" ")).toContain("--state all");
    expect(count(gh, "pr create")).toBe(0);
  });

  it("finds the pull request when gh fails after creating it", async () => {
    const { api } = await setup({ failAfterCreate: true });
    expect(await api.createDraft(draft)).toMatchObject({ ok: true, pullRequest: { number: 7 } });
  });

  it("ignores forks and prefers an open pull request", async () => {
    const fork = { ...openDraft, number: 3, isCrossRepository: true };
    const closed = { ...openDraft, number: 4, state: "CLOSED" };
    const { api } = await setup({ prs: [fork, closed, openDraft] });
    expect(await api.findForIssue("AZ1")).toMatchObject({ pullRequest: { number: 7 } });
  });

});

describe("pull request failures", { timeout: 30_000 }, () => {
  it("does not create when the search fails, is malformed or is cut off", async () => {
    const fork = { ...openDraft, isCrossRepository: true };
    const cases = [
      [{ failOn: "pr list" }, "gh_failed"],
      [{ raw: "not json" }, "malformed_output"],
      [{ raw: "{}" }, "malformed_output"],
      [{ raw: '[{"number":1}]' }, "malformed_output"],
      [{ prs: Array.from({ length: 100 }, () => fork) }, "malformed_output"]
    ] as const;
    for (const [state, reason] of cases) {
      const { gh, api } = await setup(state);
      expect(await api.createDraft(draft)).toMatchObject({ ok: false, reason });
      expect(count(gh, "pr create")).toBe(0);
    }
  });

  it("reports a failed create", async () => {
    const { api } = await setup({ failOn: "pr create" });
    expect(await api.createDraft(draft)).toMatchObject({
      ok: false, reason: "gh_failed", detail: "non_zero: HTTP 500"
    });
  });

});

describe("updating pull requests", { timeout: 30_000 }, () => {
  it("marks a draft ready once", async () => {
    const { gh, api } = await setup({ prs: [openDraft] });
    expect(await api.markReady(7)).toMatchObject({ ok: true, pullRequest: { isDraft: false } });
    expect(await api.markReady(7)).toMatchObject({ ok: true });
    expect(count(gh, "pr ready")).toBe(1);
  });

  it("creates the label when missing and adds it once", async () => {
    const { gh, api } = await setup({ prs: [openDraft] });
    expect(await api.addNeedsHumanLabel(7)).toMatchObject({ ok: true, pullRequest: { labels: ["needs-human"] } });
    expect(await api.addNeedsHumanLabel(7)).toMatchObject({ ok: true });
    expect(count(gh, "pr edit")).toBe(1);
    expect(count(gh, "label create")).toBe(1);
  });

  it("creates the label when gh prints nothing for an empty label list", async () => {
    const { api } = await setup({ prs: [openDraft], silentLabels: true });
    expect(await api.addNeedsHumanLabel(7)).toMatchObject({ ok: true, pullRequest: { labels: ["needs-human"] } });
  });

  it("changes only open pull requests from issue branches", async () => {
    const merged = await setup({ prs: [{ ...openDraft, state: "MERGED" }] });
    expect(await merged.api.markReady(7)).toMatchObject({ ok: false, reason: "not_open" });
    const foreign = await setup({ prs: [{ ...openDraft, headRefName: "feature/x" }] });
    expect(await foreign.api.addNeedsHumanLabel(7)).toMatchObject({ ok: false, reason: "not_managed" });
  });

  it("rejects invalid input and has no merge operation", async () => {
    const { gh, api } = await setup();
    expect(await api.createDraft({ ...draft, issueKey: "a b" })).toMatchObject({ reason: "invalid_request" });
    expect(await api.createDraft({ ...draft, filePath: "../x" })).toMatchObject({ reason: "invalid_request" });
    expect(await api.markReady(-1)).toMatchObject({ reason: "invalid_request" });
    expect(gh.requests).toHaveLength(0);
    expect(Object.keys(api).filter((name) => /merge/i.test(name))).toEqual([]);
    const config = { ghPath: "gh", repository: "--bad", workingDir: "." };
    expect(() => createPullRequests(config)).toThrow(TypeError);
  });
});
