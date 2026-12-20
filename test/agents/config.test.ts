import path from "node:path";
import { describe, expect, it } from "vitest";

import { loadConfig, parseConfig } from "../../src/agents/config.js";
import { projectDir } from "./world.js";

const file = path.join(projectDir, "config", "night.json");

/** Copies the shipped config and sets one dotted path, or removes it when the value is undefined. */
async function damaged(dotted: string, value: unknown): Promise<unknown> {
  const config = structuredClone(await loadConfig(file)) as unknown as Record<string, unknown>;
  const keys = dotted.split(".");
  const last = keys.pop() ?? "";
  const parent = keys.reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, config);
  if (value === undefined) Reflect.deleteProperty(parent, last);
  else parent[last] = value;
  return config;
}

describe("the night config", () => {
  it("loads the shipped file with a cap and a priced model for every mode", async () => {
    const config = await loadConfig(file);

    expect(Object.keys(config.modes)).toEqual(["thrifty", "balanced", "overdrive"]);
    for (const mode of Object.values(config.modes)) {
      expect(config.rates[mode.models.AUTO]?.baseUsd).toBeGreaterThan(0);
      expect(config.rates[mode.models.PROPOSE]?.baseUsd).toBeGreaterThan(0);
    }
    expect(config.modes.thrifty.propose).toBe(false);
  });

  it.each([
    ["sonar.url", undefined, "sonar.url"],
    ["gate.maxPolls", 0, "gate.maxPolls"],
    ["defaultMode", "fast", "defaultMode"],
    ["modes.balanced.strikes", 5, "modes.balanced"],
    ["rates.claude-opus-5-5", undefined, "rates for modes.overdrive"]
  ])("names the field that is wrong: %s", async (dotted, value, message) => {
    // The dotted path cannot hold the model id's dashes as separate keys, so rates are reached through a nested key.
    const config = dotted.startsWith("rates.") ? await removeRate() : await damaged(dotted, value);
    expect(() => parseConfig(config)).toThrow(message);
  });

  it("rejects something that is not an object", () => {
    expect(() => parseConfig(null)).toThrow(/Invalid night config/);
  });
});

async function removeRate(): Promise<unknown> {
  const config = structuredClone(await loadConfig(file)) as unknown as { rates: Record<string, unknown> };
  Reflect.deleteProperty(config.rates, "claude-opus-5-5");
  return config;
}
