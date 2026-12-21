import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "../../src/worker/process.js";
import { loadUserVariables } from "../../src/worker/userEnv.js";

const answer = (stdout: string, status: CommandResult["status"] = "ok"): CommandResult =>
  ({ status, exitCode: 0, stdout, stderr: "", truncated: false });

describe("saved user variables", () => {
  it("fills only the missing ones from the registry", async () => {
    const asked: string[] = [];
    const run = (request: CommandRequest): Promise<CommandResult> => {
      const name = request.args.at(-1) ?? "";
      asked.push(name);
      if (name === "PIPER_VOICE_DIR") return Promise.resolve(answer("", "non_zero"));
      return Promise.resolve(answer(`\r\nHKEY_CURRENT_USER\\Environment\r\n    ${name}    REG_SZ    https://d.test/h\r\n`));
    };
    const env: Record<string, string | undefined> = { SONAR_TOKEN: "kept" };
    await loadUserVariables(run, env, "win32");
    expect(env).toEqual({ SONAR_TOKEN: "kept", DISCORD_WEBHOOK_URL: "https://d.test/h" });
    expect(asked).toEqual(["DISCORD_WEBHOOK_URL", "PIPER_VOICE_DIR"]);
  });

  it("does nothing off Windows", async () => {
    const env: Record<string, string | undefined> = {};
    await loadUserVariables(() => Promise.reject(new Error("must not run")), env, "linux");
    expect(env).toEqual({});
  });
});
