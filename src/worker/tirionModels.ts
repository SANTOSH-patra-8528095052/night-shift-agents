import { runCommand, type CommandRunner } from "./process.js";
import { isRecord } from "./values.js";

export interface TirionModel {
  readonly id: string;
  /** Tirion's cheap, balanced or strong tag, when it has one. */
  readonly tier: string | null;
  /** Catalog price per million output tokens, or null when the catalog has none. */
  readonly outputUsdPerMtok: number | null;
}

export interface TirionModels {
  /** The provider profile Tirion sends Build requests to. */
  readonly provider: string;
  readonly models: readonly TirionModel[];
}

/** The `key = "value"` lines of every `[section]` in a settings dump. */
function sections(dump: string): ReadonlyMap<string, ReadonlyMap<string, string>> {
  const all = new Map<string, Map<string, string>>();
  let current = new Map<string, string>();
  for (const line of dump.split(/\r?\n/)) {
    const header = /^\[([^\]]+)\]\s*$/.exec(line)?.[1];
    if (header !== undefined) {
      current = new Map();
      all.set(header.replaceAll('"', ""), current);
      continue;
    }
    const pair = /^([\w-]+)\s*=\s*"([^"]*)"/.exec(line);
    if (pair !== null) current.set(pair[1] ?? "", pair[2] ?? "");
  }
  return all;
}

/** Follows the Build role to its model profile and provider, else takes the first provider set up. */
export function buildProvider(dump: string): string | null {
  const all = sections(dump);
  const role = all.get("roles")?.get("build");
  const named = role === undefined ? undefined : all.get(`model_profiles.${role}`)?.get("provider_profile");
  const first = [...all.keys()].find((name) => name.startsWith("provider_profiles."));
  return named ?? first?.slice("provider_profiles.".length) ?? null;
}

function toModel(value: unknown): TirionModel | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const micros = isRecord(value.pricing) ? value.pricing.output_usd_micros_per_mtok : null;
  return {
    id: value.id,
    tier: typeof value.profile === "string" && value.profile !== "" ? value.profile : null,
    outputUsdPerMtok: typeof micros === "number" ? micros / 1_000_000 : null
  };
}

function parseModels(text: string): readonly TirionModel[] {
  try {
    const parsed: unknown = JSON.parse(text);
    const list = isRecord(parsed) && isRecord(parsed.data) ? parsed.data.models : null;
    return Array.isArray(list) ? list.map(toModel).filter((model) => model !== null) : [];
  } catch {
    return [];
  }
}

/** Asks Tirion what it is set up with. Null when it cannot say; nothing secret is read or kept. */
export async function readTirionModels(executable: string, cwd: string, run: CommandRunner = runCommand): Promise<TirionModels | null> {
  const ask = async (args: readonly string[]): Promise<string> => {
    const result = await run({ executable, args, cwd, timeoutMs: 60_000, maxOutputBytes: 16 * 1024 * 1024 });
    return result.status === "ok" ? result.stdout : "";
  };
  const provider = buildProvider(await ask(["config", "dump"]));
  if (provider === null || !/^[\w-]+$/.test(provider)) return null;
  const models = parseModels(await ask(["providers", "models", provider, "--json"]));
  return models.length === 0 ? null : { provider, models };
}
