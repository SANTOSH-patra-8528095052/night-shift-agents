import type { ModelRate, ModeName, Modes } from "../core/budget.js";
import type { TirionModel, TirionModels } from "../worker/tirionModels.js";
import type { NightConfig } from "./config.js";

/** What a job is estimated at on a model that costs this much per million output tokens. */
const reference = { outputUsdPerMtok: 10, baseUsd: 0.15, perThousandFileTokensUsd: 0.03 };

function tierOf(model: string): "cheap" | "balanced" | "strong" {
  if (model.includes("haiku")) return "cheap";
  return model.includes("opus") ? "strong" : "balanced";
}

/** The same model, its dated release, or the cheapest priced model of the same tier. */
function standIn(wanted: string, models: readonly TirionModel[]): string {
  const same = models.find((model) => model.id === wanted) ??
    models.find((model) => model.id.startsWith(`${wanted}-`) && /^\d+$/.test(model.id.slice(wanted.length + 1)));
  if (same !== undefined) return same.id;
  const tier = tierOf(wanted);
  const priced = models
    .filter((model) => (model.outputUsdPerMtok ?? 0) > 0)
    .toSorted((a, b) => (a.outputUsdPerMtok ?? 0) - (b.outputUsdPerMtok ?? 0));
  const position = { cheap: 0, balanced: Math.floor(priced.length / 2), strong: priced.length - 1 }[tier];
  return (priced.find((model) => model.tier === tier) ?? priced[position] ?? models[0])?.id ?? wanted;
}

function rateFor(id: string, wanted: string, config: NightConfig, available: TirionModels): ModelRate {
  const known = config.rates[id] ?? (id.startsWith(`${wanted}-`) ? config.rates[wanted] : undefined);
  if (known !== undefined) return known;
  const price = available.models.find((model) => model.id === id)?.outputUsdPerMtok ?? reference.outputUsdPerMtok;
  const scale = price / reference.outputUsdPerMtok;
  return { baseUsd: reference.baseUsd * scale, perThousandFileTokensUsd: reference.perThousandFileTokensUsd * scale };
}

/**
 * The night on the models this Tirion really has. A chosen model is used for everything;
 * otherwise each mode keeps its own model when it is there and takes the closest one when not.
 */
export function withModels(config: NightConfig, available: TirionModels | null, chosen?: string): NightConfig {
  if (available === null) {
    if (chosen === undefined) return config;
    throw new Error("Tirion's models could not be read, so --model cannot be checked");
  }
  if (chosen !== undefined && !available.models.some((model) => model.id === chosen)) {
    throw new Error(`Tirion's ${available.provider} has no model ${chosen}`);
  }
  const rates: Record<string, ModelRate> = { ...config.rates };
  const swap = (wanted: string): string => {
    const id = chosen ?? standIn(wanted, available.models);
    rates[id] = rateFor(id, wanted, config, available);
    return id;
  };
  const change = (mode: Modes[ModeName]): Modes[ModeName] =>
    ({ ...mode, models: { AUTO: swap(mode.models.AUTO), PROPOSE: swap(mode.models.PROPOSE) } });
  const { thrifty, balanced, overdrive } = config.modes;
  return { ...config, rates, modes: { thrifty: change(thrifty), balanced: change(balanced), overdrive: change(overdrive) } };
}
