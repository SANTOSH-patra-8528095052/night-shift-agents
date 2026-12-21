import path from "node:path";
import { describe, expect, it } from "vitest";

import { applySettings } from "../../src/worker/settings.js";

describe("settings from .env", () => {
  it("replaces terminal values, and drops those the file leaves empty", () => {
    const env: Record<string, string | undefined> = { SONAR_TOKEN: "old", DISCORD_WEBHOOK_URL: "old", HOME: "/h" };
    applySettings("\uFEFFSONAR_TOKEN=new\nDISCORD_WEBHOOK_URL=\nOTHER=ignored\n", env);
    expect(env).toEqual({ SONAR_TOKEN: "new", HOME: "/h" });
  });

  it("puts the Piper folder first on PATH, whatever its spelling", () => {
    const env: Record<string, string | undefined> = { Path: "/bin" };
    applySettings("PIPER_BIN_DIR=/piper", env);
    expect(env.Path).toBe(["/piper", "/bin"].join(path.delimiter));
  });
});
