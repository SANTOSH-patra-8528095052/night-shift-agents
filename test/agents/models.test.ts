import path from "node:path";
import { describe, expect, it } from "vitest";

import { loadConfig, type NightConfig } from "../../src/agents/config.js";
import { withModels } from "../../src/agents/models.js";
import type { CommandRequest, CommandResult } from "../../src/worker/process.js";
import { buildProvider, readTirionModels, type TirionModel, type TirionModels } from "../../src/worker/tirionModels.js";
import { projectDir } from "./world.js";

const load = (): Promise<NightConfig> => loadConfig(path.join(projectDir, "config", "night.json"));
const model = (id: string, tier: string | null, outputUsdPerMtok: number | null): TirionModel => ({ id, tier, outputUsdPerMtok });

const dump = `
[provider_profiles.other]
service = "openai"
[model_profiles."mine"]
provider_profile = "my-plan"
base_model = "x"
[roles]
build = "mine"
`;

describe("what Tirion is set up with", () => {
  it("follows the Build role to its provider, else takes the first one", () => {
    expect(buildProvider(dump)).toBe("my-plan");
    expect(buildProvider("[provider_profiles.other]\nservice = \"openai\"")).toBe("other");
    expect(buildProvider("")).toBeNull();
  });

  it("lists that provider's models with their prices, and gives up quietly", async () => {
    const json = JSON.stringify({ data: { models: [{ id: "a", profile: "cheap", pricing: { output_usd_micros_per_mtok: 500000 } }, { id: "b" }, {}] } });
    const run = (list: string) => (request: CommandRequest): Promise<CommandResult> => {
      const stdout = request.args[0] === "config" ? dump : list;
      return Promise.resolve({ status: "ok", exitCode: 0, stdout, stderr: "", truncated: false });
    };
    expect(await readTirionModels("tirion", ".", run(json))).toEqual({ provider: "my-plan", models: [model("a", "cheap", 0.5), model("b", null, null)] });
    expect(await readTirionModels("tirion", ".", run("not json"))).toBeNull();
  });
});

describe("choosing models", () => {
  const gemini: TirionModels = {
    provider: "google",
    models: [model("free", "cheap", 0), model("lite", "cheap", 0.4), model("flash", "balanced", 2.5), model("pro", "strong", 7.5)]
  };

  it("takes the same tier from another provider and prices it by the catalog", async () => {
    const config = withModels(await load(), gemini);
    expect(config.modes.balanced.models).toEqual({ AUTO: "lite", PROPOSE: "flash" });
    expect(config.modes.overdrive.models.PROPOSE).toBe("pro");
    expect(config.rates.flash?.baseUsd).toBeCloseTo(0.0375);
  });

  it("keeps the configured models, or their dated release, when Tirion has them", async () => {
    const claude: TirionModels = {
      provider: "plan",
      models: [model("claude-haiku-4-5-20251001", null, 5), model("claude-sonnet-5-5", null, 10), model("claude-opus-5-5", null, 20)]
    };
    const config = withModels(await load(), claude);
    expect(config.modes.balanced.models).toEqual({ AUTO: "claude-haiku-4-5-20251001", PROPOSE: "claude-sonnet-5-5" });
    expect(config.rates["claude-haiku-4-5-20251001"]?.baseUsd).toBe(0.06);
  });

  it("uses one chosen model everywhere, and refuses one Tirion does not have", async () => {
    const config = await load();
    expect(withModels(config, gemini, "pro").modes.thrifty.models).toEqual({ AUTO: "pro", PROPOSE: "pro" });
    expect(() => withModels(config, gemini, "gpt")).toThrow("google has no model gpt");
    expect(() => withModels(config, null, "pro")).toThrow("could not be read");
    expect(withModels(config, null)).toBe(config);
  });
});
